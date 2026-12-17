"""Pipeline orchestration: INPUT -> ENRICH -> VERIFY -> STRUCTURE -> SCORE -> REVIEW (+ ROUTE)."""
from __future__ import annotations

import concurrent.futures
import contextlib
import contextvars
import copy
import functools
import logging
import time

import pandas as pd
from opentelemetry import trace

from . import web
from . import llm as llm_mod
from .llm import LLMClient
from .data import load_glassdollar, find_startup, web_profile_row, load_siemens_tools
from .enrich import enrich_local, search_web, fetch_site, combine
from .verify import verify_facts
from .summarize import summarize_offering
from .fit import match_siemens_tools
from .trend import analyze_trend
from .text import format_funding
from .profile import research_profile

log = logging.getLogger(__name__)

# Spans are no-ops until api/telemetry.py installs an SDK, so scripts and tests are unaffected.
# Each branch runs inside its own current span so the searches and completions it makes nest
# under it: the question a trace answers is which branch the 118 seconds went to.
_tracer = trace.get_tracer(__name__)


def _traced(span_name: str, fn):
    # The span name doubles as the stage a failed model call is charged to (result["degraded"]).
    stage = span_name.removeprefix("pipeline.")

    @functools.wraps(fn)
    def run(*a, **kw):
        token = llm_mod.set_stage(stage)
        started = time.time()
        try:
            with _tracer.start_as_current_span(span_name):
                return fn(*a, **kw)
        finally:
            web.mark("section", started, stage=stage)
            llm_mod.reset_stage(token)
    return run


def _submit(ex, span_name: str, fn, *a):
    # copy_context(): pool threads start with an EMPTY context, which would drop both the
    # cache-bypass ContextVar and the current span.
    return ex.submit(contextvars.copy_context().run, _traced(span_name, fn), *a)

# Headline fields the DB leaves blank but web research can establish, mapped to their key in
# the researched deep profile.
#
# The three URL rows are not cosmetic. A web-sourced row carries linkedin_url="" by construction
# (core/data.py never fills it), the non-empty filter below then drops the key entirely, and the
# profile header rendered a blank LinkedIn line for every company outside GlassDollar even though
# the URL was sitting in the search results the run had already fetched.
_BACKFILL_FIELDS = (("founded_year", "founded_year"), ("funding", "funding"),
                    ("employees_count", "employees"), ("website", "website"),
                    ("hq", "hq"),
                    ("linkedin_url", "linkedin_url"), ("crunchbase_url", "crunchbase_url"))


def _cell(value) -> str:
    """Stringify a spreadsheet cell without pandas' float artefacts.

    A column holding any blank is read as float64, so every value in it stringifies with a
    trailing ".0": an 8-person company displayed "8.0", a year "2024.0", a funding amount
    "2831100.0". Only whole floats are narrowed — a genuine 2.5 keeps its fraction — and NaN
    becomes the empty string the rest of the pipeline already treats as "no value".
    """
    if value is None:
        return ""
    if isinstance(value, float):        # numpy.float64 subclasses float; numpy.int64 does not
        if value != value:              # NaN
            return ""
        if value.is_integer():
            return str(int(value))
    return str(value)


def backfill_profile(profile: dict, deep_profile: dict) -> dict:
    """Fill BLANK profile fields from web research, in place; return the provenance map.

    GlassDollar's export frequently omits founded_year, funding and headcount, and the
    researched values otherwise exist only as evidence Facts — visible in the Evidence tab but
    never in the profile header, so the UI showed "—" for facts the run had actually
    established. Only blank fields are filled: wherever the DB has a value it stays
    authoritative. Every filled field is recorded in the returned ``profile_sources`` so the UI
    can mark it web-sourced rather than passing it off as application data.
    """
    sources: dict = {}
    for col, pkey in _BACKFILL_FIELDS:
        if str(profile.get(col, "")).strip():
            continue
        val = str(deep_profile.get(pkey, "")).strip()
        if val:
            profile[col] = val
            # Not every researched field carries a source URL (headcount has no *_source key),
            # so the origin is recorded even when the URL is unknown.
            # `{pkey}_origin` overrides "web" where the field can arrive by more than one route:
            # hq and the two profile URLs fall back to model knowledge when neither the database
            # nor the web had them, and the UI must not label that "web-sourced"
            # (profile.py's _recall_hq_offline / _recall_links_offline).
            origin = str(deep_profile.get(f"{pkey}_origin", "")).strip() or "web"
            sources[col] = {"origin": origin,
                            "url": str(deep_profile.get(f"{pkey}_source", "")).strip()}
    return sources


_PROFILE_COLS = ("company_name", "website", "hq", "founded_year", "employee_band",
                 "employees_count", "funding", "linkedin_url", "crunchbase_url",
                 "customers", "Reference customers",
                 "Business model", "Development stage of your solution")


def _header_profile(row: "pd.Series", deep_profile: dict, source: str) -> tuple[dict, dict]:
    """The profile shown at the top of the page, plus where each backfilled field came from.

    Pulled out of the end of the run so it can be built the moment the researched profile lands:
    it reads only the row and that profile, and nothing downstream touches it. That is what lets a
    reviewer start reading a company while its score is still being computed.
    """
    if source == "glassdollar":
        # row.index, not df.columns: a row resolved by domain never came out of `df` at all,
        # and reading the column list off the search frame would leave its profile empty.
        profile = {c: _cell(row.get(c, "")) for c in _PROFILE_COLS if c in row.index}
    else:                       # web row: keep only the fields we actually populated
        profile = {c: _cell(row.get(c, "")) for c in _PROFILE_COLS
                   if _cell(row.get(c, "")).strip()}
    profile_sources = backfill_profile(profile, deep_profile)
    # After the backfill, not before: a blank funding column gets filled from web research
    # here, and that value needs the same treatment. Free text passes through untouched.
    profile["funding"] = format_funding(profile.get("funding", ""))
    return profile, profile_sources


def _looks_like_domain(value: str) -> bool:
    """A single dotted token with no spaces — "phena.tech", "https://phena.tech/about"."""
    s = str(value or "").strip()
    if "://" in s:
        s = s.split("://", 1)[1]
    s = s.split("/", 1)[0]
    return bool(s) and " " not in s and "." in s and not s.endswith(".")


def _by_domain(name: str):
    """GlassDollar's by-domain lookup, or None. Best-effort: no key, no network, no match and
    an unparseable input all mean "fall through to the next resolution step"."""
    if not _looks_like_domain(name):
        return None
    s = str(name).strip()
    if "://" in s:
        s = s.split("://", 1)[1]
    s = s.split("/", 1)[0]
    if s.lower().startswith("www."):
        s = s[4:]
    try:
        from . import glassdollar_api
        company = glassdollar_api.get_client().get_company_by_domain(s)
        return glassdollar_api.company_to_row(company) if company else None
    except Exception:
        return None


@_tracer.start_as_current_span("evaluate")
def evaluate(name: str, glassdollar_path: str, tools_path: str, do_web: bool = True,
             df: "pd.DataFrame" = None, on_step=None, use_web_cache: bool = True,
             on_partial=None, tracxn=None, department: dict | None = None,
             prior_runs: list | None = None, departments: list | None = None,
             team_record: dict | None = None, depth: str = "advanced",
             basis: dict | None = None) -> dict:
    """Run the pipeline for one startup.

    ``depth="basic"`` researches the profile — the company, its summary, people, programmes,
    investors and customers, from the database row, the web search and the company's own site —
    and matches Siemens tools to it. No pillar assessment, claim verification, market trend, Team
    & Ecosystem, Market or total score: it is what the Profile view shows, and it returns the
    moment the profile is researched. ``assess_fit`` adds its Siemens Fit afterwards; Scoring & Fit
    and Market & Risk need ``"advanced"``, the full pipeline.

    ``basis`` is a basic run of the same company for an advanced search to start from: its
    profile, summary and tool match are kept and only what a basic search does not do is run —
    enrichment's own searches, the claim checks, the market trend and the scoring. Ignored when it
    is not a basic run of the company this search resolves to.

    ``departments`` assesses the startup for every listed department at once: research, Empower
    and Connect once, Collaborate per department, headed by the department whose needs it answers
    best (core/assessment.build_all). It takes precedence over ``department``.

    ``prior_runs`` are earlier stored runs of the same company. Their sourced evidence is carried
    into this one (core/carry_forward.py), so a refresh adds what it finds and never quietly drops
    what an earlier run found. Runs that resolve to a different company are ignored.

    ``department`` ({id, label, interests, demo}) scores Siemens Fit as the three pillar
    assessments for that department and routes from them (core/assessment.py). Without one the
    run is the engine's department-less evaluation, as scripts and older tests use it.

    ``use_web_cache=False`` forces every search and site fetch to hit the network. A forced
    re-evaluation must not replay cached results, or "Re-evaluate" would hand back the same
    week-old evidence it was asked to refresh.

    ``on_partial(section, data)`` is called as each part of the result becomes available, so a
    caller can show the profile while scoring is still running. The return value is unchanged and
    still complete — the callback is an addition, never a replacement.
    """
    span = trace.get_current_span()
    span.set_attribute("startup.query", name)
    span.set_attribute("startup.department", str((department or {}).get("id", "")))
    span.set_attribute("web_cache.enabled", use_web_cache)
    token = web.set_cache_enabled(use_web_cache)
    try:
        with _run_records() as records:
            web.set_search_subject(name)
            return records(_evaluate(name, glassdollar_path, tools_path, do_web, df, on_step,
                                     on_partial, tracxn, department, prior_runs, departments, team_record,
                                     depth, basis))
    finally:
        web.reset_cache_enabled(token)


@contextlib.contextmanager
def _run_records():
    """Collect a run's failed model calls and its token log; yields a function that attaches both.

    ``result["token_usage"]`` is every model call the run made — stage, model, tokens, time,
    attempts, cache hits — for the admin dashboard's per-run log. Absent when the run made no call
    (no model configured), so an offline run is unchanged.
    """
    collecting, failures = llm_mod.collect_failures()
    counting, calls = llm_mod.collect_usage()
    timing, timeline = web.collect_timeline()
    sharing, shared = web.share_searches()

    def attach(result: dict) -> dict:
        result = _with_degraded(result, failures)
        if calls and result.get("found", True):
            # The timeline rides inside the token log: it is diagnostics about the same calls, and
            # an offline run (no calls) stays exactly as it was.
            result["token_usage"] = {**llm_mod.summarize_usage(list(calls)),
                                     "searches_reused": shared["reused"],
                                     "timeline": list(timeline["events"])}
        return result
    try:
        yield attach
    finally:
        web.stop_sharing_searches(sharing)
        web.stop_collecting_timeline(timing)
        llm_mod.stop_collecting_usage(counting)
        llm_mod.stop_collecting(collecting)


def _with_degraded(result: dict, failures: list) -> dict:
    """Name every stage whose model call failed for good, so a fallback is never silent.

    Absent when nothing failed. A run with no model configured at all is not "degraded" — it never
    calls the model, records nothing here, and its engine already reads offline-fallback.
    """
    if failures and result.get("found", True):
        result["degraded"] = llm_mod.summarize_failures(failures)
    return result


def _evaluate(name: str, glassdollar_path: str, tools_path: str, do_web: bool = True,
              df: "pd.DataFrame" = None, on_step=None, on_partial=None, tracxn=None,
              department: dict | None = None, prior_runs: list | None = None,
              departments: list | None = None, team_record: dict | None = None,
              depth: str = "advanced", basis: dict | None = None) -> dict:
    basic = depth == "basic"
    # Optional progress callback: on_step(step_label, status) where status is one of
    # "running" | "done" | "error". Reporting must never break the evaluation itself.
    def _step(label: str, status: str = "running") -> None:
        if on_step is None:
            return
        try:
            on_step(label, status)
        except Exception:
            pass

    # Same contract for partial results: a consumer that throws, or a client that has hung up,
    # must not take the evaluation down with it. The run finishes and is still saved.
    def _emit(section: str, data) -> None:
        if on_partial is None:
            return
        try:
            on_partial(section, data)
        except Exception:
            pass

    _step("INPUT", "running")
    provider_row = None
    provider_status = "not_connected"
    if tracxn is not None:
        try:
            provider_row = tracxn.company_row(name)
            provider_status = "used" if provider_row is not None else "no_exact_match"
        except Exception:
            provider_status = "unavailable"
    if provider_row is not None:
        df = pd.DataFrame([provider_row])
    if df is None:
        # API mode: the database is huge, so search for just this name instead of loading all.
        from . import glassdollar_api
        try:
            df = glassdollar_api.search_as_df(name)
        except glassdollar_api.GlassDollarError:
            df = pd.DataFrame()   # search unavailable -> treat as a DB miss and fall back to web
    llm = LLMClient()
    row = provider_row if provider_row is not None else find_startup(df, name)
    source = "tracxn" if provider_row is not None else "glassdollar"
    hydrated = False
    # The row a basic run's web lookup assembled, for the advanced search that starts from it.
    stored_row = _basis_row(basis) if not basic and provider_row is None else None
    if row is None:
        # A domain is a stronger identity than a fuzzy name match at 0.82: "phena.tech"
        # resolves to exactly one company, while "Phena" competes with FENA Holdings and
        # Phenna Group. Tried before falling through to the web, so a reviewer who pastes a
        # URL still gets the database record rather than a scraped reconstruction of it.
        row = _by_domain(name)
        hydrated = row is not None     # by-domain returns the full company, not a search hit
    if row is None:
        # Not confidently in the GlassDollar database -> research it live on the web. The basic
        # run already did, five searches and an extraction ago: its row is that lookup's answer.
        row = stored_row if stored_row is not None else web_profile_row(name, llm=llm)
        source = "web"
        if row is None:
            _step("INPUT", "error")
            return {"found": False, "query": name, "source": "none",
                    "available": sorted(df.get("company_name", pd.Series(dtype=str)).astype(str).tolist())}
        do_web = True            # web-sourced startup must be enriched/verified online
    else:
        # The paginated /v1/companies list can return lighter objects than /v1/companies/{id}.
        # If this row came from the API, hydrate the full profile (referenced_customers,
        # long_description, ...) once so downstream steps see complete data. Best-effort only.
        gd_id = "" if hydrated else str(row.get("glassdollar_id", "")).strip()
        if gd_id and gd_id.lower() != "nan":
            try:
                from . import glassdollar_api
                full = glassdollar_api.get_company_row(int(float(gd_id)))
                if full is not None:
                    # keep any existing non-empty values, fill the rest from the detailed row
                    merged = full.to_dict()
                    for k, v in row.to_dict().items():
                        if str(v).strip() and not str(merged.get(k, "")).strip():
                            merged[k] = v
                    row = pd.Series(merged)
            except Exception:
                pass
    _step("INPUT", "done")
    trace.get_current_span().set_attribute("startup.source", source)
    # The company is resolved and nothing else is known yet. Emitting here is what lets the page
    # put up a header with the real name instead of whatever the reviewer typed.
    _emit("identity", {"company": str(row.get("company_name", "")) or name, "source": source})
    from . import carry_forward
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    priors = carry_forward.usable_priors(prior_runs, carry_forward.identity(
        str(row.get("company_name", "")) or name, row.get("website", ""), row.get("domain", "")))
    # The team section's own refresh is carried like an earlier run, in date order, and anything an
    # earlier run or that refresh already found is not searched for again (research_profile).
    stored_team = carry_forward.team_run(team_record)
    if stored_team:
        priors = sorted(priors + [stored_team], key=carry_forward._when)
    known_team = carry_forward.known_team(priors)
    carried: dict = {}

    tools = load_siemens_tools(tools_path)
    _step("ENRICH", "running")
    # Only the free part of enrichment (the row's facts, the pitch deck) is waited for here. Its
    # search wave and the site fetch run inside the pool below, because summary, fit, profile and
    # trend need neither — they used to start ~20s into every run, when both had finished.
    local = enrich_local(row)
    # The profile as the ROW already knows it — name, site, HQ, founded year, funding, stage —
    # before any research runs. Emitted because the deep-profile branch is the slowest thing in
    # the pipeline by a wide margin: measured on a real run it returned at 112s of 118s, so a page
    # that waits for it waits for essentially the whole evaluation and the progressive render buys
    # nothing. This is safe to show early precisely because `backfill_profile` only ever fills
    # BLANK fields — the richer version that replaces it adds values, it never changes one.
    # `profile_researching` marks a profile the branch is still adding to, so the page can say
    # "still researching" where it would otherwise render a section's empty state as a finding.
    # Only partials carry it; the stored result never does.
    _emit("profile", {**dict(zip(("profile", "profile_sources", "deep_profile"),
                                 (*_header_profile(row, {}, source), {}))), "profile_researching": True})

    # verify / summarize / fit / trend are independent LLM steps — run them concurrently.
    _step("VERIFY", "running")
    _step("STRUCTURE", "running")
    _step("REVIEW", "running")
    from .traction import score_traction, gather_traction_inputs, apply_traction
    from .judgment import score_research, decision_research
    company = str(row.get("company_name", "")) or name
    web.set_search_subject(company)
    # Only the same company, as the same kind of record: a basic run of another resolution of the
    # name is not this company's profile.
    based = basis if not basic and provider_row is None and _usable_basis(basis, company, source) else None
    deps = list(departments or ([department] if department else []))
    # The raw database values ride along in the result: the header profile only keeps funding
    # after format_funding has rounded it, and "€2.0M" can be €1.96M, one band lower.
    traction_inputs = {"origin": {"glassdollar": "GlassDollar", "tracxn": "Tracxn"}.get(source, "application"),
                       **{k: _cell(row.get(k, "")) for k in
                          ("funding", "employees_count", "employee_band", "customers")}}
    team = pillar_result = market = None
    # One pool for the research branches AND the scoring after them. Scoring used to start only
    # once all five branches had returned, which put fit's ~35s match call in front of everything.
    # Only the model score and Empower read fit; Team & Ecosystem, Market, concept extraction,
    # Connect and Collaborate start the moment the other four branches land (pillar_match._evidence
    # never cites fit), and only Empower and the model score wait for fit itself.
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        # Pool threads start with an EMPTY context, so anything submitted plainly here loses
        # the cache-bypass ContextVar set by evaluate() and falls back to its default (True):
        # a forced refresh would keep replaying cached searches and completions for the whole
        # of the profile / trend research, which is most of the run.
        def _spawn(section, fn, *a):
            return _submit(ex, f"pipeline.{section}", fn, *a)

        searched = _spawn("enrich", search_web, row) if do_web else None
        site = _spawn("enrich", fetch_site, row) if do_web else None

        def _enriched():
            # Assembled exactly as enrich() returns it, so verification reads the same facts.
            out = combine(local, searched.result() if searched else None, site.result() if site else None)
            _step("ENRICH", "done")
            return out
        enriched = ex.submit(_enriched)

        def _verify():
            return verify_facts(row, enriched.result(), llm)

        def _profile_progress(snapshot):
            # The researched header before the recall nets finish, through the same carry-forward
            # merge as the final one. Its own report dict: what was carried is counted once, below.
            merged = carry_forward.merge_profile(snapshot, priors, now.isoformat(timespec="seconds"), {})
            p, ps = _header_profile(row, merged["profile"], source)
            _emit("profile", {"profile": p, "profile_sources": ps, "deep_profile": merged["profile"],
                              "profile_researching": True})

        jobs = {
            "summary": _spawn("summary", summarize_offering, row, local["pitch_pdf"], llm),
            # deep structured profile: founders / advisors / programs / parent group / commercial.
            # Enrichment's site pages and search results go in as futures: the branch waits for
            # each only where it first reads it (core/profile.research_profile).
            "profile": _spawn("profile", research_profile, row, llm, do_web,
                              _Pick(site, "site"), _Pick(searched, "web"), _profile_progress, known_team),
            # Siemens Fit is on the Profile view, so a basic search runs the tool match too.
            "fit": _spawn("fit", match_siemens_tools, row, local["pitch_pdf"], tools, llm),
        } if based is None else {
            # An advanced search of a company whose basic run is on hand adds what that run lacks
            # and researches nothing it holds: its summary, its profile (already merged with the
            # earlier runs' evidence) and its tool match are taken as they are. Each took a model
            # call or a search wave to produce, and the fit match was the longest call on the chain.
            "summary": _have(based["summary"]),
            "profile": _have({"profile": copy.deepcopy(based["deep_profile"]), "facts": _stored_facts(based)}),
            "fit": (_have(based["fit"]) if based.get("fit")
                    else _spawn("fit", match_siemens_tools, row, local["pitch_pdf"], tools, llm)),
        }
        if not basic:
            # Everything the Profile view does not read: the claim checks and the market.
            # trend uses niche keywords derived inside analyze_trend (stage 1); we pass an empty
            # list here and it derives its own terms. Kicked off early so it runs in parallel.
            jobs.update({
                "verification": _spawn("verification", _verify),
                "trend": _spawn("trend", analyze_trend, row, "", [], llm, do_web),
            })
        # Collected as they land rather than in a fixed order. The five branches differ by tens of
        # seconds — the profile chain alone runs four recall nets — and awaiting them in a written
        # order meant a summary that finished in three seconds sat unread until the slowest branch
        # returned. `.result()` still raises here exactly as it did, so a failing branch fails the
        # run the same way.
        done: dict = {}
        research = None
        early: dict = {}
        # The research without the trend, once the trend provably cannot reach a scorer's evidence
        # (False when it can). The trend was the last branch to land in every measured run.
        trend_free = None
        f_empower = None
        pending = {fut: section for section, fut in jobs.items()}
        for fut in concurrent.futures.as_completed(pending):
            section = pending[fut]
            done[section] = fut.result()
            if section == "profile" and based is None:
                done[section] = carry_forward.merge_profile(
                    done[section], priors, now.isoformat(timespec="seconds"), carried)
            elif section == "trend":
                done[section] = carry_forward.merge_trend(
                    done[section], priors, now.isoformat(timespec="seconds"), now.date(), carried)
            if section == "verification":
                _step("VERIFY", "done")
            elif section == "fit":
                _step("STRUCTURE", "done")
            if section == "profile":
                # The header profile depends only on the row and the researched profile — nothing
                # downstream mutates it — so it is assembled here rather than after routing, which
                # is what lets the page render a company while its score is still being computed.
                deep_profile = done["profile"]["profile"]
                profile, profile_sources = _header_profile(row, deep_profile, source)
                _emit("profile", {"profile": profile, "profile_sources": profile_sources,
                                  "deep_profile": deep_profile, "profile_researching": False})
            else:
                _emit(section, done[section])
            if basic:
                continue
            if (deps and trend_free is None and "trend" not in done
                    and all(s in done for s in ("verification", "summary", "profile"))):
                # Team & Ecosystem, the pillar concepts, Collaborate and Empower read the trend
                # only through the evidence budget, which almost always runs out before reaching
                # it. When it does, they start now on the same evidence they would read later;
                # Market, Connect and the model score still wait, because they read the trend.
                from .pillar_match import evidence_settled_without
                facts = enriched.result()["facts"] + done["profile"]["facts"]
                candidate = _research(name, row, facts, done, profile, trend=None)
                trend_free = candidate if evidence_settled_without(candidate, "trend") else False
                if trend_free:
                    early = _start_fit_free_scoring(ex, trend_free, company, deps, llm, do_web,
                                                    trend_free=True)
            if research is None and all(s in done for s in jobs if s != "fit"):
                enrichment = enriched.result()
                research, traction = _join_research(name, row, enrichment, done, profile,
                                                    profile_sources, traction_inputs, _emit)
                if deps:
                    early = _start_fit_free_scoring(ex, research, company, deps, llm, do_web,
                                                    started=early)
            if deps and f_empower is None and "fit" in done and "prep" in early:
                # Empower reads fit and the prepared concepts, never the trend: it starts on
                # whichever research started the concepts, the moment fit lands.
                f_empower = _submit(ex, "pipeline.pillars", _pillar_after, early["prep"], "Empower",
                                    {**(trend_free or research), "fit": done["fit"], "company": company}, llm)
        _step("REVIEW", "done")
        if basic:
            return _basic_result(name, row, source, provider_status, llm, enriched.result(), done, priors,
                                 carried, traction_inputs, _emit)

        fit = done["fit"]
        verification, summary, trend = done["verification"], done["summary"], done["trend"]
        deep_profile = done["profile"]["profile"]
        research = {**research, "fit": fit}
        _step("SCORE", "running")
        # The model score, Team & Ecosystem and the three pillars read the same finished research;
        # each is emitted as it lands, which is what lets the page show the component scores while
        # Siemens Fit and the total are still pending.
        if deps:
            f_score = _submit(ex, "pipeline.score", score_research, research, llm)
            sc = apply_traction(f_score.result(), traction)
            _step("SCORE", "done")
            _emit("score", sc)
            team = early["team"].result()
            _emit("team_ecosystem", team)
            market = early["market"].result()
            _emit("market", market)
            from .pillar_match import package_pillars, for_department
            state = early["prep"].result()
            shared = {"Empower": f_empower.result(), "Connect": early["Connect"].result()}
            # One packaged pillar result per department: Empower and Connect are shared, Collaborate
            # is that department's own. The first department's state IS the prepared state.
            pillar_results = {
                d["id"]: package_pillars(state if i == 0 else for_department(state, d),
                                         {"Empower": shared["Empower"],
                                          "Collaborate": early[("Collaborate", d["id"])].result(),
                                          "Connect": shared["Connect"]})
                for i, d in enumerate(deps)}
        else:
            sc = apply_traction(score_research(research, llm), traction)
            _step("SCORE", "done")
            _emit("score", sc)
    _step("ROUTE", "running")
    from .route import _portfolio_stance
    from .programs import assess_sfs
    sfs = assess_sfs(row, deep_profile, fit)
    rt = {"portfolio_stance": _portfolio_stance(fit), "sfs_relevant": bool(sfs.get("relevant")),
          **{f"sfs_{k}": sfs.get(k) for k in ("status", "line", "lines", "blockers", "rationale")}}
    if not deps:
        rt.update(decision_research(research, llm))
    _step("ROUTE", "done")

    # The provider and model that actually ran. This used to be "openai:" + LLM_MODEL whichever
    # key was set, so every Gemini run was recorded as openai:gpt-5.4.
    engine = f"{llm.provider}:{llm.model}" if llm.available else "offline-fallback"
    if source == "web":
        engine += " · web-sourced"
    stats = enrichment.get("search_stats") or {}
    if stats.get("timed_out"):
        # Surface partial coverage instead of letting it look like a complete run.
        engine += f" · {stats['timed_out']}/{stats.get('requested', 0)} web queries timed out"

    result = {
        "found": True,
        "source": source,
        "engine": engine,
        "provider_status": {"tracxn": provider_status},
        "company": str(row.get("company_name", "")) or name,
        "profile": profile,
        "profile_sources": profile_sources,
        "summary": summary,
        "facts": [f.as_dict() for f in enrichment["facts"]],
        "verification": verification,
        "fit": fit,
        "score": sc,
        "routing": rt,
        "trend": trend,
        "deep_profile": deep_profile,
        "traction": traction,
        "traction_inputs": traction_inputs,
    }
    if priors or carried:
        result["carry_forward"] = {"prior_runs": len(priors), **carried}
    if departments:
        from .assessment import build_all
        result = build_all(result, deps, pillar_results, team, market)
        _emit("departments", result["departments"])
        _emit("assessment", result["assessment"])
        _emit("score", result["score"])
    elif department:
        from .assessment import build
        result = build(result, department, pillar_results[department["id"]], team, market)
        _emit("assessment", result["assessment"])
        # Again, because the headline now carries the weighted total: a partial that later
        # disagrees with the stored result is worse than no partial.
        _emit("score", result["score"])
    _emit("routing", result["routing"])
    return result


def _basic_result(name, row, source, provider_status, llm, enrichment, done, priors, carried,
                  traction_inputs, _emit) -> dict:
    """A basic search's result: the researched profile and what it rests on, marked
    ``depth: "basic"`` so the page offers an advanced search where scoring would be, rather than
    an empty score.

    Siemens Fit is not in it. It used to be assessed here, after the profile had landed, and a
    reviewer waited ~15s more for a profile that was already complete (measured: profile at 43s,
    result at 61s). ``assess_fit`` assesses it afterwards, from this result, into the same run.
    The tool match (``fit``) stays: it runs beside the profile research and lands before it.

    ``profile_facts_at`` is where the profile's own facts start in ``facts``, and a web-resolved
    company keeps its ``application`` (the row the web lookup assembled — public by construction;
    a database row is never stored, it carries the applicant's contact details): an advanced
    search starts from this run instead of researching the profile again (``basis``)."""
    deep_profile = done["profile"]["profile"]
    profile, profile_sources = _header_profile(row, deep_profile, source)
    facts = enrichment["facts"] + done["profile"]["facts"]
    _emit("facts", [f.as_dict() for f in facts])
    engine = f"{llm.provider}:{llm.model}" if llm.available else "offline-fallback"
    if source == "web":
        engine += " · web-sourced"
    result = {"found": True, "depth": "basic", "source": source, "engine": engine,
              "provider_status": {"tracxn": provider_status},
              "company": str(row.get("company_name", "")) or name,
              "profile": profile, "profile_sources": profile_sources, "summary": done["summary"],
              "facts": [f.as_dict() for f in facts], "profile_facts_at": len(enrichment["facts"]),
              "deep_profile": deep_profile,
              "traction_inputs": traction_inputs, "fit": done.get("fit")}
    if source == "web":
        result["application"] = {k: _cell(v) for k, v in row.items()}
    if priors or carried:
        result["carry_forward"] = {"prior_runs": len(priors), **carried}
    return result


# The steps of a basic run's Siemens Fit, in the order they start. ``assess_fit`` reports each as
# it starts and as it finishes, so the page can say what is being worked on instead of a spinner.
FIT_STEPS = ("concepts", "empower", "connect", "collaborate", "route")
# What a stored run carries that is the API's or this function's own, not research.
_NOT_RESEARCH = ("run_id", "run_created_at", "cached", "freshness", "private", "token_usage", "degraded")


@_tracer.start_as_current_span("assess_fit")
def assess_fit(result: dict, departments: list, llm: "LLMClient | None" = None, do_web: bool = True,
               on_step=None, application: dict | None = None) -> dict:
    """A basic run with its Siemens Fit: the three pillars for every department, as the run's own.

    Assessed exactly as it was inside the basic search (Empower and Connect once, Collaborate per
    department; no Team & Ecosystem or Market, so no total), on the research the run holds.
    ``application`` is the database row for a run that does not store one (see ``_basic_result``);
    the evidence reads it last, so it matters only for a company with little research.

    ``on_step(step, state, detail)`` — state "running" | "done" — reports FIT_STEPS as they go.
    The model calls made here are added to the run's own token log and its degraded stages."""
    from .assessment import build_all
    llm = llm or LLMClient()

    def step(name, state, detail=""):
        if on_step is not None:
            try:
                on_step(name, state, detail)
            except Exception:
                pass

    base = {k: v for k, v in result.items() if k not in _NOT_RESEARCH}
    run = {**base, "verification": None, "trend": None,
           "application": base.get("application") or application or {}}
    with _run_records() as records:
        pillars = _pillars_for_all(run, list(departments), llm, do_web, step)
        step("route", "running")
        out = build_all(base, list(departments), pillars, None, None)
        out["depth"] = "basic"
        fresh = records({"found": True})
    step("route", "done")
    usage, added = result.get("token_usage") or {}, fresh.get("token_usage") or {}
    if added:
        # After the research's own calls on the run's clock, so the waterfall draws one run.
        at = max([c.get("start_ms", 0) + c.get("duration_ms", 0) for c in usage.get("log") or []] + [0])
        shift = lambda rows: [{**r, "start_ms": r.get("start_ms", 0) + at} for r in rows]  # noqa: E731
        out["token_usage"] = {**llm_mod.summarize_usage(list(usage.get("log") or []) + shift(added["log"])),
                              "searches_reused": usage.get("searches_reused", 0) + added.get("searches_reused", 0),
                              "timeline": list(usage.get("timeline") or []) + shift(added.get("timeline") or [])}
    elif usage:
        out["token_usage"] = usage
    degraded = list(result.get("degraded") or []) + list(fresh.get("degraded") or [])
    if degraded:
        out["degraded"] = degraded
    return out


class _Pick:
    """One key of a future's dict result, itself readable like a future; None stays None."""

    def __new__(cls, future, key):
        return None if future is None else super().__new__(cls)

    def __init__(self, future, key):
        self._future, self._key = future, key

    def result(self):
        return self._future.result()[self._key]


def _have(value) -> "concurrent.futures.Future":
    """A branch whose answer is already on hand, read like one that ran."""
    done = concurrent.futures.Future()
    done.set_result(value)
    return done


def _basis_row(basis) -> "pd.Series | None":
    """The row a web-resolved basic run stored, or None (see ``_basic_result``)."""
    if not isinstance(basis, dict) or basis.get("depth") != "basic" or basis.get("source") != "web":
        return None
    row = basis.get("application")
    return pd.Series(row) if isinstance(row, dict) and str(row.get("company_name", "")).strip() else None


def _usable_basis(basis, company: str, source: str) -> bool:
    """A basic run of this very company, resolved the same way, with everything an advanced
    search takes from it."""
    return (isinstance(basis, dict) and basis.get("depth") == "basic" and bool(basis.get("found", True))
            and basis.get("source") == source
            and str(basis.get("company", "")).strip().casefold() == str(company).strip().casefold()
            and isinstance(basis.get("deep_profile"), dict) and bool(str(basis.get("summary") or "").strip())
            and isinstance(basis.get("profile_facts_at"), int))


def _stored_facts(basis: dict) -> list:
    """The profile's own facts of a stored basic run, as the Facts they were."""
    from .provenance import Fact
    out = []
    for fact in (basis.get("facts") or [])[basis["profile_facts_at"]:]:
        try:
            out.append(Fact(**fact))
        except TypeError:
            continue
    return out


def _join_research(name, row, enrichment, done, profile, profile_sources, traction_inputs, _emit):
    """The research every scorer reads, assembled once the four branches other than fit land."""
    from .traction import score_traction, gather_traction_inputs
    deep_profile = done["profile"]["profile"]
    enrichment["facts"].extend(done["profile"]["facts"])
    _emit("facts", [f.as_dict() for f in enrichment["facts"]])
    # The traction rubric needs no model, so it is ready the moment the research joins — well
    # before the scoring completion returns — and goes to the page on its own.
    traction = score_traction(gather_traction_inputs({
        "company": str(row.get("company_name", "")) or name, "traction_inputs": traction_inputs,
        "profile": profile, "profile_sources": profile_sources, "deep_profile": deep_profile,
        "verification": done["verification"]}))
    _emit("traction", traction)
    return _research(name, row, enrichment["facts"], done, profile, done["trend"]), traction


def _research(name, row, facts, done, profile, trend) -> dict:
    """The research dict every scorer reads. ``facts`` already include the profile's."""
    return {"company": name, "application": row.to_dict(), "profile": profile,
            "deep_profile": done["profile"]["profile"], "summary": done["summary"], "fit": None,
            "facts": [f.as_dict() for f in facts],
            "verification": done.get("verification"), "trend": trend}


def _start_fit_free_scoring(ex, research, company, departments, llm, do_web,
                            started: dict | None = None, trend_free: bool = False) -> dict:
    """Everything in scoring that never reads fit, started while fit may still be running.

    Concepts, Connect, Team & Ecosystem and Market are department-independent and run once;
    Collaborate runs once per department, in parallel.

    ``trend_free`` starts only what never reads the trend (``research`` has none yet); a later
    call with ``started`` adds Market and Connect and keeps every job already running.
    """
    from .team_ecosystem import assess_team
    from .market import assess_market
    from .pillar_match import prepare_pillars
    run = {**research, "company": company}
    early = dict(started or {})

    def start(key, span, fn, *a):
        if key not in early:
            early[key] = _submit(ex, span, fn, *a)

    start("team", "pipeline.team_ecosystem", assess_team, research, llm)
    start("prep", "pipeline.pillars", prepare_pillars, run, departments[0], llm, do_web)
    for i, d in enumerate(departments):
        start(("Collaborate", d["id"]), "pipeline.pillars", _pillar_after, early["prep"],
              "Collaborate", run, llm, None if i == 0 else d)
    if not trend_free:
        start("market", "pipeline.market", assess_market, research, llm)
        start("Connect", "pipeline.pillars", _pillar_after, early["prep"], "Connect", run, llm)
    return early


def _pillar_after(prep, pillar, run, llm, department=None) -> dict:
    """One pillar once its concepts are ready — with assess_pillars' own fallbacks.

    ``department`` switches the prepared state to another department's needs catalog.
    """
    from .pillar_match import assess_pillar, for_department
    from .pillars import unassessed
    try:
        state = prep.result()
        if not state["model"]:
            return unassessed(pillar, "model_unavailable", "The assessment model is not configured.")
        if department is not None:
            state = for_department(state, department)
        return assess_pillar(pillar, state, run, llm)
    except Exception:
        return unassessed(pillar, "error", "This pillar could not be assessed.")


@_tracer.start_as_current_span("assess_department")
def assess_department(result: dict, department: dict, llm: "LLMClient | None" = None,
                      do_web: bool = True) -> dict:
    """A new department run from an existing one's research — no enrichment, no profile search.

    Siemens Fit is the only department-specific part of an evaluation. Team & Ecosystem is reused
    when the source run already holds a current one; the startup research itself is not redone.
    """
    llm = llm or LLMClient()
    with _run_records() as records:
        return records(_assess_department(result, department, llm, do_web))


@_tracer.start_as_current_span("assess_departments")
def assess_departments(result: dict, departments: list, llm: "LLMClient | None" = None,
                       do_web: bool = True) -> dict:
    """An existing run's research assessed for every department, without researching again.

    The all-departments counterpart of assess_department: Empower and Connect once, Collaborate
    per department, headed by the department whose needs the startup answers best.
    """
    llm = llm or LLMClient()
    with _run_records() as records:
        return records(_assess_department(result, departments, llm, do_web))


def _pillars_for_all(run: dict, departments: list, llm, do_web: bool, on_step=None) -> dict:
    """{department id: packaged pillar result}, sharing everything but Collaborate.

    ``on_step(step, state, detail)`` reports the concepts, each shared pillar and Collaborate
    (once all departments' are in) as they start and finish."""
    from .pillar_match import prepare_pillars, assess_pillar, for_department, package_pillars
    from .pillars import unassessed
    say = on_step or (lambda *a: None)
    say("concepts", "running")
    state = prepare_pillars(run, departments[0], llm, do_web)
    found = sum(len(v or []) for v in (state.get("concepts") or {}).values())
    say("concepts", "done", f"{found} grounded concept{'' if found == 1 else 's'}" if state["model"] else "")
    states = {d["id"]: state if i == 0 else for_department(state, d) for i, d in enumerate(departments)}
    if not state["model"]:
        none = {p: unassessed(p, "model_unavailable", "The assessment model is not configured.")
                for p in ("Empower", "Collaborate", "Connect")}
        return {i: package_pillars(st, dict(none)) for i, st in states.items()}

    def one(pillar, st):
        try:
            return assess_pillar(pillar, st, run, llm)
        except Exception:
            return unassessed(pillar, "error", "This pillar could not be assessed.")

    def shared(pillar, st):
        out = one(pillar, st)
        say(pillar.lower(), "done")
        return out

    labels = ", ".join(str(d.get("label") or d["id"]) for d in departments)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2 + len(departments)) as ex:
        for name in ("empower", "connect"):
            say(name, "running")
        say("collaborate", "running", labels)
        f_emp = _submit(ex, "pipeline.pillars", shared, "Empower", state)
        f_con = _submit(ex, "pipeline.pillars", shared, "Connect", state)
        f_col = {i: _submit(ex, "pipeline.pillars", one, "Collaborate", st) for i, st in states.items()}
        collaborate = {i: f.result() for i, f in f_col.items()}
        say("collaborate", "done", labels)
        emp, con = f_emp.result(), f_con.result()
        return {i: package_pillars(states[i], {"Empower": emp, "Collaborate": collaborate[i],
                                               "Connect": con}) for i in states}


def _assess_department(result: dict, department, llm, do_web: bool) -> dict:
    """``department`` is one department's dict, or a list of them for an all-departments run."""
    from .assessment import build, build_all
    from .pillar_match import assess_pillars
    from .team_ecosystem import assess_team, VERSION as TEAM_VERSION
    from .market import assess_market, VERSION as MARKET_VERSION
    many = isinstance(department, list)
    base = {k: v for k, v in result.items()
            if k not in ("assessment", "department", "departments", "run_id", "run_created_at", "cached",
                         "freshness", "private", "department_assessments", "original_score",
                         "token_usage", "degraded")}
    from .judgment import score_research, VERSION as JUDGMENT_VERSION
    from .traction import apply_traction, with_traction
    base = with_traction(base)
    prior = (result.get("assessment") or {}).get("team_ecosystem") or {}
    old_score = base.get("score") or {}
    # The market component comes from the model score. A source run stored before that score
    # existed (or whose scoring failed) has no market number, and reusing it would leave this
    # department's total pending for a reason that has nothing to do with the department.
    rescore = not (old_score.get("version") == JUDGMENT_VERSION and old_score.get("status") == "assessed")
    reuse_team = prior.get("status") == "assessed" and prior.get("version") == TEAM_VERSION
    prior_market = result.get("market") or {}
    reuse_market = prior_market.get("status") == "assessed" and prior_market.get("version") == MARKET_VERSION
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        f_pill = (ex.submit(contextvars.copy_context().run, _pillars_for_all, base, department, llm, do_web)
                  if many else _submit(ex, "pipeline.pillars", assess_pillars, base, department, llm, do_web))
        f_team = None if reuse_team else _submit(ex, "pipeline.team_ecosystem", assess_team, base, llm)
        f_score = _submit(ex, "pipeline.score", score_research, base, llm) if rescore else None
        f_market = None if reuse_market else _submit(ex, "pipeline.market", assess_market, base, llm)
        market = f_market.result() if f_market else prior_market
        team = f_team.result() if f_team else prior
        if f_score:
            base["score"] = apply_traction(f_score.result(), base.get("traction"))
        pillars = f_pill.result()
    if many:
        return build_all(base, department, pillars, team, market)
    return build(base, department, pillars, team, market)
