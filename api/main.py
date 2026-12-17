"""FastAPI backend for the Siemens Startup Evaluation Agent.

Wraps the existing core pipeline (evaluate / search) behind a REST API so a
proper frontend (React, Tracxn-style) can drive it. Run history persists in SQLite.

Run locally:   uvicorn api.main:app --reload --port 8000
In Docker:     see docker-compose.yml (service `api`)
"""
from __future__ import annotations

import logging
import os
import sys
import pathlib
import threading
import time
from datetime import datetime, timedelta, timezone

# Ensure the project root is importable when launched as `uvicorn api.main:app`.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from fastapi import Depends, FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, StreamingResponse
from typing import Literal

from pydantic import BaseModel, Field

import glob

import pandas as pd

import core
from core.solve import load_challenges, set_challenge_status
from core.chat import run_brief
from core import s3 as _s3
from api import store
from api.auth import Principal, current_user, require_admin, sessions, settings as auth_settings
from api.auth import admin_upns as auth_admin_upns, db_admin_upns as auth_db_admin_upns
from api.auth import router as auth_router
from api.security import SecurityMiddleware
from api.telemetry import setup_telemetry
from api import flight
from api.routes_evidence import router as evidence_router

log = logging.getLogger(__name__)


# ---------------------------------------------------------------- local applications file
# The local Siemens applications Excel (pitch-form rows + pdfs/ of decks). General name search
# and evaluation stay on the GlassDollar API.
# Set GLASSDOLLAR_XLSX or drop the file in DATA_DIR.
def _find_local_xlsx() -> str:
    cand = os.getenv("GLASSDOLLAR_XLSX", "").strip()
    if cand and os.path.exists(cand):
        return cand
    if os.path.exists(core.DEFAULT_GLASSDOLLAR):
        return core.DEFAULT_GLASSDOLLAR
    hits = sorted(glob.glob(os.path.join(str(core.BASE_DIR), "*.xlsx")))
    if hits:
        return hits[0]
    # Fall back to S3
    import tempfile
    local = os.path.join(tempfile.gettempdir(), "glassdollar_applications.xlsx")
    fetched = _s3.fetch_data_file("data/glassdollar_applications.xlsx", local)
    return fetched


_LOCAL_XLSX = _find_local_xlsx()
_local_df: "pd.DataFrame | None" = None
_local_df_mtime = 0.0

# One-time, idempotent: populate the normalized entity tables from any runs saved
# before the schema existed.
try:
    store.backfill_entities()
    store.backfill_assessment_records()
except Exception:
    pass

# Give the engine its result cache. Injected rather than imported by core/ so nothing in core/
# depends on api/ and the engine still runs (uncached) from tests, scripts.
# A shared per-minute budget for model requests, set to the provider's quota. Off unless LLM_RPM
# is set: the right number depends on the gateway or Gemini tier, and a guessed one either throttles
# for nothing or protects nothing.
if int(os.getenv("LLM_RPM", "0") or 0) > 0:
    core.llm.install_rate_limiter(flight.llm_gate(int(os.environ["LLM_RPM"])))

try:
    core.web.install_cache(store.cache_get, store.cache_put, store.cache_get_entry)
    store.cache_purge_expired()
except Exception:
    pass
store.private_purge_expired()


def _get_local_df() -> "pd.DataFrame | None":
    global _local_df, _local_df_mtime
    if not _LOCAL_XLSX:
        return None
    # Re-read when the daily refresh (api/applications_sync.py) has replaced the file.
    try:
        mtime = os.path.getmtime(_LOCAL_XLSX)
    except OSError:
        return _local_df
    if _local_df is None or mtime != _local_df_mtime:
        df = pd.read_excel(_LOCAL_XLSX).fillna("")
        df.columns = [str(c).strip() for c in df.columns]
        _local_df, _local_df_mtime = df, mtime
    return _local_df

# Docs can be disabled in production deployments with API_DOCS=0.
_docs = os.getenv("API_DOCS", "1") == "1"
app = FastAPI(title="Siemens Startup Evaluation Agent API", version="0.2.0",
              docs_url="/docs" if _docs else None, redoc_url=None,
              openapi_url="/openapi.json" if _docs else None)

# Order matters: CORS outermost, then security headers/auth/rate-limit.
# CORS is locked to explicit origins (no wildcard) — the React dev server and the
# containerized UI. Override with CORS_ORIGINS (comma-separated).
_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173").split(",") if o.strip()]
app.add_middleware(SecurityMiddleware)
app.add_middleware(CORSMiddleware, allow_origins=_origins, allow_credentials=True,
                   allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                   allow_headers=["Authorization", "Content-Type", "X-CSRF-Token"])
setup_telemetry(app)

# Build and validate auth config here rather than at import of api.auth: this runs after
# `import core` has loaded .env, and it is where a missing client secret should stop the
# process — not on the first sign-in attempt.
auth_settings()


def _log_admin_count() -> None:
    """Say how many admins exist, because the alternative is discovering it via a 403.

    Counts only — never the addresses. They are personal data, and this log is shipped to
    wherever the platform collects container output.

    A deployment with zero admins is a working app that nobody can administer, and the
    fail-closed default means that is exactly what you get until ADMIN_UPNS is set. Warn
    loudly rather than let it look like a permissions bug weeks later.
    """
    try:
        seeded = len(auth_admin_upns())
        granted = len(auth_db_admin_upns() - auth_admin_upns())
    except Exception:
        log.warning("[admin] could not determine the admin list at startup", exc_info=True)
        return
    if seeded + granted == 0:
        log.warning("[admin] NOBODY is an administrator: ADMIN_UPNS is unset and no in-app "
                    "grants exist. /admin will 403 for every user, including you.")
    else:
        log.info("[admin] %d seeded admin(s) from ADMIN_UPNS, %d granted in-app", seeded, granted)


_log_admin_count()

# Registered before the SPA catch-all at the bottom of this file, which would otherwise
# swallow /api/auth/* and serve index.html instead.
app.include_router(auth_router)
app.include_router(evidence_router)
from api.tracxn import router as tracxn_router, client_for as tracxn_client_for
app.include_router(tracxn_router)
from api.jobs import router as jobs_router
from api import workspace
app.include_router(jobs_router)
from api.interests import router as interests_router
app.include_router(interests_router)
from api.assessments import router as assessments_router
app.include_router(assessments_router)
from api.databases import router as databases_router
app.include_router(databases_router)
from api import applications_sync
app.include_router(applications_sync.router)
applications_sync.start()
from api import partner
app.include_router(partner.router)
app.include_router(partner.admin_router)


class EvaluateBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=200, description="Startup name to evaluate")
    do_web: bool = True
    save: bool = True
    refresh: bool = Field(False, description="Force a fresh evaluation, bypassing the cache")
    # "basic" researches the profile only (core/pipeline.py); "advanced" adds Scoring & Fit and
    # Market & Risk. Advanced by default, so an older client keeps getting what it always got.
    depth: Literal["basic", "advanced"] = "advanced"
    # Accepted from older clients and ignored: every evaluation is assessed for all departments
    # and recommends the best one for Collaborate.
    department_id: str | None = Field(None, max_length=60, pattern=r"^[A-Za-z0-9_-]+$")


class AskTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(..., max_length=4000)


class AskBody(BaseModel):
    question: str = Field(..., min_length=2, max_length=2000)
    run_id: int | None = Field(None, description="Ground the answer in this evaluated run")
    # Earlier turns of this chat, so a follow-up keeps its subject. Bounded, because an unbounded
    # history would be an unbounded prompt. The conversation itself is stored (store.chat_threads),
    # but only for the reviewer to resume it; what the model reads is still these turns.
    history: list[AskTurn] = Field(default_factory=list, max_length=12)
    # "zorro": the profile's helper (core.chat._ZORRO_SYSTEM). His conversation lives on the page for
    # one visit, so it is not added to the reviewer's assistant thread.
    persona: Literal["assistant", "zorro"] = "assistant"
    # Zorro revising a chart already on the canvas: his CANVAS replaces that item rather than adding one.
    canvas_target: int | None = Field(None, ge=1)


# Neither of the two bodies below carries a `reviewer` any more: it is taken from the
# session. Pydantic ignores unknown fields by default, so a stale client still sending one
# is silently disregarded rather than rejected — which is exactly right, since the whole
# point is that a client cannot choose who gets credited. Do not add extra="forbid" here;
# that would turn a harmless old browser tab into a hard 422.
class OverrideBody(BaseModel):
    new_pillar: str = Field(..., pattern="^(Connect|Collaborate|Empower|Pass)$")
    reason: str = Field(..., min_length=5, max_length=1000)
    evidence_note: str = Field("", max_length=2000)


class ChallengeStatusBody(BaseModel):
    status: str = Field(..., pattern="^(pending|approved|rejected)$")


class SavedViewBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    columns: list[str] = Field(default_factory=list, max_length=40)
    filters: dict = Field(default_factory=dict)


def _gd_key() -> bool:
    return bool(core.GLASSDOLLAR_API_KEY or os.getenv("GLASSDOLLAR_API_KEY", ""))


@app.get("/health")
def health() -> dict:
    """Liveness only, and deliberately empty of detail.

    This endpoint is unauthenticated because the Docker healthcheck and the load balancer
    both need it, which also means it is reachable from outside. It used to report the S3
    bucket name, the LLM provider and model, and which API keys were configured — a free
    reconnaissance summary for anyone who found the hostname. The diagnostics moved to
    /api/status, behind the session guard.
    """
    return {"status": "ok"}


@app.get("/api/status")
def status(user: Principal = Depends(current_user)) -> dict:
    """What /health used to say, for signed-in reviewers.

    The S3 bucket name is not repeated here: it is a target rather than something a
    reviewer can act on, and Settings never displayed it.
    """
    _llm = core.LLMClient()
    return {"status": "ok",
            "llm": _llm.available,
            "llm_provider": _llm.provider,
            "llm_model": _llm.model if _llm.available else "",
            "glassdollar_key": bool(core.GLASSDOLLAR_API_KEY or os.getenv("GLASSDOLLAR_API_KEY", "")),
            "data_source": "glassdollar_api",
            "applications_file": os.path.basename(_LOCAL_XLSX) if _LOCAL_XLSX else "",
            "applications_count": int(len(_get_local_df())) if _LOCAL_XLSX else 0,
            "s3_available": _s3._available(),
            # Whether stored runs survive a redeploy: "restored" / "fresh" / "local" are healthy,
            # "failed" means this container is not saving to S3 (see store._restore_from_s3).
            "db_sync": {k: store.sync_state[k] for k in ("restore", "blocked", "superseded", "last_upload")}}


@app.get("/api/search")
def search(q: str, limit: int = 10) -> dict:
    """Name search — GlassDollar API first, then the local applications xlsx.

    GlassDollar leads because it is the live, curated record: it spans far more companies
    than the 429-row export and its fields are the ones the pipeline would otherwise
    reconstruct from DuckDuckGo. The xlsx stays as the second source rather than being
    dropped — it carries pitch-form answers (business model, development stage, the Siemens
    function selections, the deck) that the API does not expose — and it is the only source
    at all when no key is configured."""
    q, limit = q[:200], max(1, min(limit, 25))
    if not q.strip():
        return {"results": []}

    results: list = []
    seen_names: set = set()

    if _gd_key():
        try:
            df = core.search_glassdollar(q.strip(), limit=limit)
            for row in df.to_dict("records"):
                name = str(row.get("company_name", "")).strip()
                if not name or name.lower() in seen_names:
                    continue
                seen_names.add(name.lower())
                results.append({
                    "company_name": name,
                    "hq": str(row.get("hq", "")),
                    "website": str(row.get("website", "")),
                    "source": "glassdollar",
                })
        except Exception:
            # Don't fail the whole search if the API is down — local results still show.
            pass

    # Local xlsx — always available, no key needed.
    # Results are sorted so "starts with" matches appear before "contains" matches.
    local = _get_local_df()
    if local is not None:
        name_col = "company_name" if "company_name" in local.columns else local.columns[0]
        q_lower = q.strip().lower()
        names_series = local[name_col].astype(str)
        mask = names_series.str.lower().str.contains(q_lower, na=False)
        hits = local[mask].copy()
        # sort: names that start with the query first, then the rest alphabetically
        hits["_starts"] = names_series[mask].str.lower().str.startswith(q_lower).astype(int)
        hits = hits.sort_values("_starts", ascending=False).head(limit)
        for row in hits.to_dict("records"):
            name = str(row.get(name_col, "")).strip()
            if not name or name.lower() in seen_names:
                continue
            seen_names.add(name.lower())
            results.append({
                "company_name": name,
                "hq": str(row.get("hq", "")),
                "website": str(row.get("website", "")),
                "source": "applications",
            })

    return {"results": results[:limit]}


# Cache-first: a stored evaluation younger than this is returned instead of re-running
# the whole pipeline (external calls + LLM). Override with EVAL_TTL_DAYS; refresh=true bypasses.
EVAL_TTL_DAYS = float(os.getenv("EVAL_TTL_DAYS", "7"))


def _freshness(created_at: str) -> dict:
    from datetime import datetime, timezone
    try:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(created_at)).total_seconds() / 86400
    except Exception:
        age = -1
    return {"last_evaluated_at": created_at, "age_days": round(age, 1),
            "ttl_days": EVAL_TTL_DAYS,
            "status": "fresh" if 0 <= age <= EVAL_TTL_DAYS else "stale"}


@app.post("/api/evaluate")
def evaluate(body: EvaluateBody, user: Principal = Depends(current_user)) -> dict:
    """Cache-first full pipeline run. Returns the stored evaluation when one exists and
    is younger than EVAL_TTL_DAYS; refresh=true forces a new run (old runs are retained
    for audit/history). Uses the GlassDollar API when a key is set; otherwise the local
    applications file serves as the dev/test company source.

    The evaluation itself is shared — one company is evaluated once for the whole team —
    but the *search* is recorded against the caller, which is what gives each reviewer
    their own list without duplicating any of the expensive work.
    """
    name = body.name.strip()
    principal = user.as_reviewer()
    cached = _evaluation_cached(name, body, user)
    return cached if cached is not None else _run_evaluation(name, body, principal, user=user)


def _department(department_id, user) -> dict:
    """The selected department's profile, or a 422 that says what is missing."""
    if not department_id:
        raise HTTPException(422, "Choose a department before starting an evaluation.")
    from api.interests import profiles
    dep = next((d for d in profiles(user)["departments"] if d["id"] == department_id), None)
    if dep is None:
        raise HTTPException(422, f"Unknown department '{department_id}'.")
    return dep


PREWARM_CONCURRENCY = int(os.getenv("PREWARM_CONCURRENCY", "2"))


def _all_departments(user) -> list[dict]:
    """Every configured department. An evaluation is assessed for all of them and recommends the
    one whose needs the startup answers best, so nobody has to guess a department up front."""
    from api.interests import profiles
    departments = profiles(user)["departments"]
    if not departments:
        raise HTTPException(503, "No departments are configured.")
    return departments


def _all_key(departments: list[dict]) -> str:
    """The assessment key an all-departments run must carry to count as current today."""
    from core import catalogs
    from core.assessment import all_departments_key
    return all_departments_key({"siemens_tools": catalogs.tools_catalog(),
                                "xcelerator": catalogs.xcelerator_catalog()},
                               {d["id"]: catalogs.department_catalog(d) for d in departments})


def _current_key(department: dict) -> str:
    """The assessment key a run must carry to count as current for this department today."""
    from core import catalogs
    from core.assessment import assessment_key
    return assessment_key({"siemens_tools": catalogs.tools_catalog(),
                           "xcelerator": catalogs.xcelerator_catalog(),
                           "department_needs": catalogs.department_catalog(department)})


def _evaluation_cached(name, body, user):
    """Only an exact hit: same company, assessed for every department against the current rubric
    and every current catalog. A run for one department (the old flow) is not a hit."""
    started = time.monotonic()
    if body.refresh:
        return None
    key = _all_key(_all_departments(user))
    if tracxn_client_for(user):
        cached = workspace.private_latest(user.oid, name, "*", key)
    else:
        cached = store.latest_department_run(name, "*", key)
    if cached and cached.get("depth") == "basic" and body.depth != "basic":
        # A basic run holds Siemens Fit under the same key, but no total: never an advanced hit.
        cached = None
    if cached is None and body.depth == "basic" and not tracxn_client_for(user):
        # A basic search is served by any fresh run of the company — an advanced one holds the same
        # profile and more. An advanced search is never served a basic run: it would have no score.
        latest = store.latest_run_for_alias(name)
        if latest and latest.get("found", True) and _freshness(latest.get("run_created_at", ""))["status"] == "fresh":
            cached = latest
    if cached:
        cached["cached"] = True
        cached["freshness"] = _freshness(cached.get("run_created_at", ""))
        if not cached.get("private"):
            store.record_search(user.as_reviewer(), name, company_name=str(cached.get("company", "")),
                                run_id=cached.get("run_id"), served_from="cache",
                                duration_ms=_elapsed_ms(started))
    return cached


def _run_evaluation(name: str, body: "EvaluateBody", principal, on_partial=None, user=None,
                    departments: list | None = None, background: bool = False) -> dict:
    """The uncached half of /api/evaluate, shared with the streaming route and the job queue.

    Extracted rather than duplicated: the endpoints must agree on what a fresh evaluation is,
    including which searches get to replay from cache and what is recorded against the reviewer.
    Every fresh run passes through here, which is why the concurrency cap and the one-run-per-
    company rule (api/flight.py) live here and not on any one route.

    ``background`` is for work no reviewer is waiting on (scripts/prewarm.py): it takes a slot only
    when nobody is queued, at PREWARM_CONCURRENCY, and runs without a signed-in user, so it passes
    ``departments`` itself and records no search.
    """
    # Timed from here so the wait for a free slot counts: it is part of what the reviewer waited.
    started = time.monotonic()
    departments = departments or (_all_departments(user) if user else None)
    tracxn = tracxn_client_for(user, core.LLMClient()) if user else None

    def queued(emit):
        return lambda position: emit("queue", {"position": position})

    if tracxn:
        # A Tracxn-backed run is private to its reviewer, so it is never shared — only queued.
        emit = on_partial or (lambda s, d: None)
        with flight.slot(queued(emit)):
            return _fresh_evaluation(name, body, principal, emit, user, departments, tracxn, started)
    # Per depth: an advanced request that joined a basic run in flight would get no score.
    key = flight.flight_key(name, "refresh" if body.refresh else "", body.depth)

    led = []

    def lead(emit):
        led.append(True)
        with flight.slot(queued(emit), **({"limit": PREWARM_CONCURRENCY, "background": True}
                                          if background else {})):
            return _fresh_evaluation(name, body, principal, emit, user, departments, None, started)

    res = flight.single_flight(key, lead, on_partial)
    if not led:
        # Attached to another reviewer's run of the same company: the work is theirs, the
        # search is ours.
        store.record_search(principal, name, company_name=str(res.get("company", "")),
                            run_id=res.get("run_id"), served_from="shared", duration_ms=_elapsed_ms(started))
    return res


def _basic_basis(name: str) -> dict | None:
    """The fresh basic run of this company an advanced search starts from, or None.

    "Run advanced search" on a basic profile used to research the whole company again: resolve it,
    search for its people, programmes and customers, rewrite the summary, redo the tool match — a
    minute of work whose answer was on the page the reviewer pressed the button on. The engine now
    keeps that run's profile and adds what it lacks (core/pipeline.evaluate ``basis``)."""
    latest = store.latest_run_for_alias(name)
    if latest and latest.get("depth") == "basic" and latest.get("found", True) \
            and _freshness(latest.get("run_created_at", ""))["status"] == "fresh":
        return latest
    return None


def _fresh_evaluation(name, body, principal, on_partial, user, departments, tracxn,
                      started: float | None = None) -> dict:
    basis = None
    if departments and not body.refresh and not tracxn and body.depth == "advanced":
        # Recent research exists (a one-department run, or one assessed against older catalogs):
        # it is reused and only the department assessments are redone — as a NEW run, never a
        # rewrite of the old one.
        research = store.latest_research_run(name)
        if research and _freshness(research.get("run_created_at", ""))["status"] == "fresh":
            from core.pipeline import assess_departments
            res = assess_departments(research, departments, do_web=body.do_web)
            return _saved(res, name, body, principal, served_from="research", started=started)
        basis = _basic_basis(name)
    df = None if _gd_key() else _get_local_df()
    # An explicit refresh must re-search: serving cached hits would replay the very evidence
    # the caller asked to renew.
    token = core.web.set_cache_private(True) if tracxn else None
    try:
        res = core.evaluate(name, None, core.DEFAULT_TOOLS_CSV, do_web=body.do_web, df=df,
                            use_web_cache=not body.refresh, on_partial=on_partial, tracxn=tracxn,
                            departments=departments, prior_runs=store.prior_runs_for(name),
                            team_record=store.latest_enrichment(name, "team"), depth=body.depth,
                            **({"basis": basis} if basis else {}))
        if tracxn and res.get("found") and res.get("depth") == "basic" and departments:
            # A private run has no shared row to complete later, so its Siemens Fit is assessed
            # here, before it is filed (api/workspace.private_save files it by what it holds).
            from core.pipeline import assess_fit
            res = assess_fit(res, departments, do_web=body.do_web)
    finally:
        if token is not None:
            core.web.reset_cache_private(token)
    if not res.get("found"):
        raise HTTPException(status_code=404,
                            detail=f"No match for '{body.name}' in GlassDollar or on the web.")
    if res.get("source") == "tracxn":
        from datetime import datetime, timezone
        res.update(cached=False, run_created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"))
        return workspace.private_save(user.oid, name, res) if body.save else res
    if basis and res.get("deep_profile") == basis.get("deep_profile") and res.get("summary") == basis.get("summary"):
        # The basic run this one took its profile and summary from: what was written from them for
        # that run (the business flow) is this run's too. Only when the engine did take them.
        res["based_on_run"] = basis.get("run_id")
    return _saved(res, name, body, principal, started=started)


def _elapsed_ms(started: float | None) -> int | None:
    return None if started is None else int((time.monotonic() - started) * 1000)


def _saved(res: dict, name: str, body: "EvaluateBody", principal, served_from: str = "fresh",
           started: float | None = None) -> dict:
    if body.save:
        # The typed query is filed as an alias so the next reviewer who types it the same
        # way is served from the database instead of re-running the pipeline.
        res["run_id"] = store.save_run(res, aliases=[name])
    store.record_search(principal, name, company_name=str(res.get("company", "")),
                        run_id=res.get("run_id"), served_from=served_from,
                        duration_ms=_elapsed_ms(started))
    from datetime import datetime, timezone
    res["cached"] = served_from != "fresh"
    res["run_created_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    res["freshness"] = _freshness(res["run_created_at"])
    return res


@app.post("/api/evaluate/stream")
def evaluate_stream(body: EvaluateBody, user: Principal = Depends(current_user)):
    """The same evaluation as /api/evaluate, delivered in pieces as they become available.

    A fresh run takes a minute or two, and all of it used to arrive at once: the page showed a
    skeleton until routing finished, even though the company profile was ready long before. The
    profile now reaches the browser the moment it is assembled.

    Server-sent events over POST, so `fetch` + a stream reader rather than `EventSource` — that is
    GET-only and this has to carry the session cookie. `core.evaluate` is blocking, so it runs on a
    worker thread and pushes onto a queue this generator drains; `copy_context()` carries the
    cache-bypass ContextVar across that boundary, the same rule as every other thread in the
    engine. The final `done` event carries the complete result, so a client that ignores every
    partial still gets exactly what /api/evaluate returns.
    """
    import contextvars
    import json
    import queue
    import threading

    name = body.name.strip()
    principal = user.as_reviewer()
    events: "queue.Queue" = queue.Queue()

    # A cache hit is not a pipeline run: it emits one `done` and nothing else, so the cached path
    # stays byte-identical to the non-streaming endpoint.
    cached = _evaluation_cached(name, body, user)
    if cached:
        events.put(("done", cached))
        events.put(None)

    def _work():
        try:
            res = _run_evaluation(name, body, principal,
                                  on_partial=lambda s, d: events.put(("partial",
                                                                      {"section": s, "data": d})), user=user)
            events.put(("done", res))
        except HTTPException as exc:
            events.put(("error", {"detail": exc.detail, "status": exc.status_code}))
        except Exception as exc:                        # pragma: no cover - defensive
            log.exception("[evaluate/stream] %s failed", name)
            events.put(("error", {"detail": str(exc), "status": 500}))
        finally:
            events.put(None)

    if events.empty():
        threading.Thread(target=contextvars.copy_context().run, args=(_work,),
                         daemon=True).start()

    def _stream():
        while True:
            item = events.get()
            if item is None:
                return
            event, payload = item
            # `default=str` rather than a bespoke encoder: a partial can carry a pandas or
            # datetime value, and a serialisation error mid-stream would truncate the response
            # with no way for the client to tell that from a dropped connection.
            yield f"event: {event}\ndata: {json.dumps(payload, default=str)}\n\n"

    return StreamingResponse(_stream(), media_type="text/event-stream",
                             # Proxies buffer text/event-stream by default, which would hold every
                             # partial until the run finished and quietly undo the whole point.
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/my/searches")
def my_searches(limit: int = 200, user: Principal = Depends(current_user)) -> dict:
    """The startups THIS reviewer has searched. Explore's data source.

    Lists are private: there is no parameter that widens this to another principal. The
    team-wide view lives at /api/admin/searches behind require_admin.
    """
    return {"runs": sorted(workspace.private_list(user.oid) + store.list_user_runs(user.oid, limit=max(1, min(limit, 500))),
                           key=lambda r: r.get("created_at", ""), reverse=True)[:max(1, min(limit, 500))]}


@app.get("/api/my/views")
def my_views(user: Principal = Depends(current_user)) -> dict:
    return {"views": store.list_views(user.oid)}


@app.post("/api/my/views")
def my_view_save(body: SavedViewBody, user: Principal = Depends(current_user)) -> dict:
    """Upsert one grid view. Views used to live in localStorage, so they were per-browser
    rather than per-person; keying them on the Entra oid is what makes them follow a
    reviewer between machines."""
    return store.save_view(user.oid, body.name, body.columns, body.filters)


@app.delete("/api/my/views/{name}")
def my_view_delete(name: str, user: Principal = Depends(current_user)) -> dict:
    if not store.delete_view(user.oid, name):
        raise HTTPException(status_code=404, detail=f"No saved view named {name!r}.")
    return {"deleted": name}


@app.get("/api/runs")
def runs(limit: int = 100, user: Principal = Depends(require_admin)) -> dict:
    """Every run from every reviewer. Admin-only since lists became private — reviewers
    read their own via /api/my/searches, which returns rows of exactly this shape."""
    return {"runs": store.list_runs(limit=limit)}


@app.get("/api/admin/overview")
def admin_overview(days: int = 30, user: Principal = Depends(require_admin)) -> dict:
    """Usage metrics: sessions, searches, distinct users, cache-hit rate, busiest companies."""
    return store.admin_overview(recent_days=max(1, min(days, 365)))


@app.get("/api/admin/searches")
def admin_searches(limit: int = 200, user: Principal = Depends(require_admin)) -> dict:
    """The raw activity log — who searched what, when, and whether it hit the cache."""
    return {"searches": store.list_searches(limit=limit)}


class AdminGrant(BaseModel):
    upn: str = Field(..., description="Sign-in name (UPN) to grant administrator access to")
    note: str = Field("", description="Optional note recorded with the grant")


@app.get("/api/admin/admins")
def admin_list(user: Principal = Depends(require_admin)) -> dict:
    """Both sources of admin rights, tagged, because they behave differently.

    An `env` row comes from ADMIN_UPNS and cannot be revoked here — it is the recovery path
    that guarantees the deployment is never left with nobody able to administer it. The UI
    needs the tag to omit the revoke control rather than offer one that would silently fail.
    """
    seeded = sorted(auth_admin_upns())
    granted = [a for a in store.list_admins() if a["upn"] not in set(seeded)]
    return {
        "admins": [{"upn": u, "source": "env", "granted_by": "", "granted_at": "", "note": ""}
                   for u in seeded] + granted,
        "you": user.upn,
    }


@app.post("/api/admin/admins")
def admin_grant(body: AdminGrant, user: Principal = Depends(require_admin)) -> dict:
    """Grant administrator access to another sign-in name."""
    upn = (body.upn or "").strip().lower()
    # Not full RFC 5322 — just enough to catch a display name or a typo'd domain before it
    # becomes a row nobody can match against and everybody assumes is working.
    if not upn or "@" not in upn or " " in upn or upn.startswith("@") or upn.endswith("@"):
        raise HTTPException(status_code=422, detail="Enter a full sign-in name, e.g. name@siemens.com.")
    if upn in auth_admin_upns():
        raise HTTPException(status_code=409,
                            detail=f"{upn} is already an administrator via ADMIN_UPNS.")
    row = store.grant_admin(upn, granted_by=user.upn, note=body.note or "")
    if row is None:
        raise HTTPException(status_code=409, detail=f"{upn} is already an administrator.")
    log.info("[admin] %s granted admin access (by %s)", upn, user.upn)
    return row


@app.delete("/api/admin/admins/{upn}")
def admin_revoke(upn: str, user: Principal = Depends(require_admin)) -> dict:
    """Revoke an in-app grant.

    Two refusals, both about not creating a state that can only be repaired from the AWS
    console: an ADMIN_UPNS-seeded admin does not live here to be removed, and the last
    remaining admin may not remove themselves.
    """
    target = (upn or "").strip().lower()
    if target in auth_admin_upns():
        raise HTTPException(
            status_code=409,
            detail=f"{target} is an administrator via the ADMIN_UPNS setting, which cannot be "
                   "changed from here. Edit it on the server and restart.")
    remaining = (auth_admin_upns() | auth_db_admin_upns()) - {target}
    if not remaining:
        raise HTTPException(
            status_code=409,
            detail="This is the only administrator left. Grant access to someone else first, "
                   "or nobody will be able to administer this deployment.")
    if not store.revoke_admin(target):
        raise HTTPException(status_code=404, detail=f"{target} is not an administrator.")
    log.info("[admin] %s revoked admin access (by %s)", target, user.upn)
    return {"upn": target, "revoked": True}


@app.get("/api/companies")
def companies() -> dict:
    """Canonical company records (normalized tables) with people/programs/customers."""
    return {"companies": store.list_companies()}


@app.get("/api/runs/{run_id}")
def run_detail(run_id: int, user: Principal = Depends(current_user)) -> dict:
    res = workspace.private_get(user.oid, run_id) if run_id < 0 else store.get_run(run_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Run {run_id} not found.")
    return res


def _run_for(run_id: int, user: Principal) -> dict:
    res = workspace.private_get(user.oid, run_id) if run_id < 0 else store.get_run(run_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Run {run_id} not found.")
    return res


@app.post("/api/runs/{run_id}/business-flow")
def run_business_flow(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """The profile's "How this startup works": five plain, cited sentences (core/business_flow.py).
    Written once per run and kept in the database; served from there on every later read. A flow
    the research leaves short searches for the missing steps, so it runs in the background and the
    page polls (api/jobs.in_background)."""
    from api.jobs import LOOKUP_TTL, in_background
    from core.business_flow import VERSION, business_flow
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    progress = f"flow-progress:{run_id}"

    def stored():
        # A flow written by an older version is written again: v2 kept whatever the run's own
        # research covered, which for a young company was often three of the five steps.
        flow = store.latest_enrichment(company, "business_flow", run_id=run_id)
        if flow and flow.get("version") == VERSION:
            return flow
        # An advanced search that started from a basic run kept that run's profile and summary
        # (core/pipeline.evaluate ``basis``), so the flow written from them is this run's too. It
        # used to be written again — the wheel a reviewer had just read went back to a skeleton for
        # up to 20s, and could come back worded differently.
        earlier = res.get("based_on_run")
        flow = store.latest_enrichment(company, "business_flow", run_id=earlier) if earlier else None
        if flow and flow.get("version") == VERSION and flow.get("status") == "ok":
            store.save_enrichment(company, "business_flow",
                                  {k: v for k, v in flow.items() if k not in ("stored_at", "from_store")},
                                  run_id=run_id, user_oid=user.oid)
            return flow
        return None

    def compute():
        # The two gunicorn workers can each start one for the same first view; the second waits
        # for the first and reads what it saved.
        with _flow_lock(run_id):
            again = stored()
            if again:
                return again
            try:
                # The steps the run's own research covers go to the page while the missing ones
                # are still searched for (see business_flow ``on_partial``).
                out = business_flow(res, core.LLMClient(), on_partial=lambda flow: sessions().put(
                    progress, {"partial": flow}, LOOKUP_TTL))
            finally:
                sessions().delete(progress)
            if out.get("status") == "ok":
                store.save_enrichment(company, "business_flow", {**out, "provider": "model"},
                                      run_id=run_id, user_oid=user.oid)
            return out
    return in_background(f"{run_id}:business_flow", compute, ready=stored,
                         pending=lambda: sessions().get(progress) or {})


_flow_locks: dict[int, threading.Lock] = {}
_flow_locks_guard = threading.Lock()
# How long a team record whose search did not fully answer is shown before it is searched again.
_TEAM_RETRY_SECONDS = 900


def _application_for(res: dict) -> dict | None:
    """The database row behind a stored run, for Siemens Fit's evidence; None when it cannot be found.

    A web-resolved run stores its own (public) row. A database row is never stored with a run —
    the applications file carries the applicant's contact details — so it is looked up again."""
    if isinstance(res.get("application"), dict) or res.get("source") != "glassdollar":
        return res.get("application") if isinstance(res.get("application"), dict) else None
    try:
        company = str(res.get("company", ""))
        df = core.search_as_df(company) if _gd_key() else _get_local_df()
        row = core.find_startup(df, company) if df is not None else None
        return None if row is None else row.to_dict()
    except Exception:
        return None


@app.post("/api/runs/{run_id}/siemens-fit")
def run_siemens_fit(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """A basic run's Siemens Fit: assessed once, after the profile, into the run itself.

    A basic search returns when the profile is researched; the three pillars for every department
    took ~15s more, and a reviewer waited for them with a finished profile on screen. They are
    assessed here instead, in the background, and the page polls (api/jobs.in_background): each
    poll says which steps are under way and which are done (core/pipeline.FIT_STEPS), and the last
    one says ``done`` — the run then holds its assessment, read back through /api/runs/{id}.

    One assessment per run however many reviewers have it open (the key carries no reviewer), under
    the same concurrency limit as an evaluation: it is the evaluation's own tail."""
    from api.jobs import LOOKUP_TTL, in_background
    from core.pipeline import assess_fit
    res = _run_for(run_id, user)
    if res.get("assessment"):
        return {"status": "done"}
    if res.get("depth") != "basic" or run_id < 0:
        return {"status": "none"}           # nothing to assess here: not a basic run, or a private one
    progress = f"fit-progress:{run_id}"

    def compute():
        current = store.get_run(run_id)
        if not current or current.get("assessment"):
            return {"status": "done"}
        guard = threading.Lock()
        steps: dict = {}
        finished: list = []

        def step(name, state, detail=""):
            with guard:
                steps[name] = {"state": state, "detail": str(detail or "")[:200]}
                if state == "done" and name not in finished:
                    finished.append(name)
                sessions().put(progress, {"steps": dict(steps), "finished": list(finished)}, LOOKUP_TTL)

        step("queue", "running")
        with flight.slot(lambda position: None):
            step("queue", "done")
            out = assess_fit(current, _all_departments(user), do_web=True, on_step=step,
                             application=_application_for(current))
        store.complete_run(run_id, out)
        sessions().delete(progress)
        return {"status": "done"}

    return in_background(f"fit:{run_id}", compute,
                         ready=lambda: {"status": "done"} if (store.get_run(run_id) or {}).get("assessment") else None,
                         pending=lambda: sessions().get(progress) or {})


def _flow_lock(run_id: int) -> threading.Lock:
    with _flow_locks_guard:
        return _flow_locks.setdefault(run_id, threading.Lock())


@app.post("/api/runs/{run_id}/lookup/team")
def run_team(run_id: int, refresh: bool = False, user: Principal = Depends(current_user)) -> dict:
    """The founders, programmes, investors and partners on record for this run's company.

    A full evaluation does not search for these again once any run has found them; this is where
    they are searched on request (``refresh``). The result is merged into what the run and earlier
    refreshes hold — the run's own entries first and in order, since Team & Ecosystem cites them by
    position — stored, and read by the next full evaluation as one more earlier run. Like the other
    lookups it never rewrites the run, so it moves no score until the company is evaluated again.
    Declared before the generic lookup route so "team" is not read as one of its kinds.

    The evaluation reads the team off short search passages, which miss what a full page says:
    Radical Dot's run had two founders without a background, one programme and no investors. So
    a company's first open searches once more in the background — the model's own web search,
    every item checked against its page (core/profile.search_team_web) — with investors from the
    funding lookup (core/traction_lookup.py), and stores the result for every later open."""
    from datetime import datetime, timezone
    from api.jobs import in_background
    from core.profile import TEAM_SEARCHES, TEAM_VERSION, _program_key, merge_team, refresh_team, search_team_web
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    dp = res.get("deep_profile") or {}
    profile = res.get("profile") or {}
    run_lists = {"founders": dp.get("founders"), "key_team": dp.get("key_team"), "advisors": dp.get("advisors"),
                 "programs": dp.get("programs"), "investors": (dp.get("commercial") or {}).get("investors")}
    tried = f"team-search-tried:{company.casefold()}"

    def answered(record: dict | None) -> list:
        """The lists this agent's searches answered for a stored record; none for an older agent's."""
        if not record or record.get("version") != TEAM_VERSION:
            return []
        return [k for k in TEAM_SEARCHES if k in (record.get("searched") or [])]

    def investors() -> dict:
        """The funding lookup's investors (stored, or looked up now): it names a round's lead and
        every angel, where the evaluation's passages found one of Radical Dot's seven."""
        funding = store.latest_enrichment(company, "funding")
        if funding or sessions().get(f"team-funding-tried:{company.casefold()}"):
            return _funding_investors(funding)
        found = _lookup_now("funding", res, company, user, refresh=False)
        if not found.get("rounds") and not found.get("investors"):
            # Searched and found no investors: the next open does not pay for the same search.
            sessions().put(f"team-funding-tried:{company.casefold()}", {"at": time.time()}, 86400)
        return _funding_investors(found)

    def searched(search) -> dict:
        import concurrent.futures
        import contextvars
        # The team search and the funding lookup each take about a minute; side by side, not in turn.
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            found = ex.submit(contextvars.copy_context().run, search)
            backers = ex.submit(contextvars.copy_context().run, investors)
            found, backers = found.result(), backers.result()
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        stored = store.latest_enrichment(company, "team") or {}
        done = set(answered(stored)) | set(found.get("searched") or [])
        # What this search found goes last: merge_team marks what the last record adds as new.
        out = {**merge_team(run_lists, stored, backers, found), "retrieved_at": now,
               "version": TEAM_VERSION, "searched": [k for k in TEAM_SEARCHES if k in done]}
        # A partner already listed as a programme is shown once, however it is spelled: "TUM Venture
        # Labs ChemSPACE" the partner is "TUM Venture Labs" the programme.
        # Containment counts only for names of 8+ characters: a programme called "TUM" must not hide
        # the TUM Catalysis Research Center.
        listed = [k for k in (_program_key(p.get("name", "")) for p in out.get("programs") or []) if k]

        def same(a, b):
            short, long = sorted((a, b), key=len)
            return a == b or (len(short) >= 8 and short in long)
        out["partners"] = [x for x in out.get("partners") or []
                           if not any(same(k, _program_key(x.get("name", ""))) for k in listed)]
        store.save_enrichment(company, "team", out, run_id=None, user_oid=user.oid)
        if len(out["searched"]) < len(TEAM_SEARCHES):
            # A search that failed or timed out is tried again, but not on every open in between.
            sessions().put(tried, {"at": time.time()}, _TEAM_RETRY_SECONDS)
        return {**out, "from_store": False}

    if refresh:
        row = pd.Series({"company_name": company, "website": profile.get("website", ""),
                         "domain": profile.get("domain", ""), "short_description": res.get("summary", "")})
        return in_background(f"{user.oid}:{run_id}:team-refresh",
                             lambda: searched(lambda: refresh_team(company, row, core.LLMClient())))

    def on_hand():
        # Searched once per company, on its first open: the evaluation's own lists cannot say what
        # they miss — Radical Dot's second run had two programmes and a filler sentence for a
        # background, and still lacked the CEO, three programmes and six investors.
        # "Searched" means every list's search answered. Humanoid's first open fell in a run whose
        # model was failing: the search answered nothing, the empty record was stored, and it was
        # then read as the company's team on every later open — no programme or partner was ever
        # looked for again. Such a record is still shown, but only until the search is retried.
        stored = store.latest_enrichment(company, "team")
        if not stored:
            return None
        if len(answered(stored)) < len(TEAM_SEARCHES) and not sessions().get(tried):
            return None
        return {**merge_team(run_lists, stored, _funding_investors(store.latest_enrichment(company, "funding"))),
                "retrieved_at": stored.get("retrieved_at", ""), "searched": answered(stored), "from_store": True}
    return in_background(f"{user.oid}:{run_id}:team",
                         lambda: searched(lambda: search_team_web(company, str(profile.get("website") or ""), core.LLMClient())),
                         ready=on_hand)


def _funding_investors(funding: dict | None) -> dict:
    """The funding lookup's investors in Team & Ecosystem's shape: {name, source_url}, each carrying
    the page that names it (a Tracxn answer has none to link, and says Tracxn instead)."""
    out, seen = [], set()

    def add(name, sources):
        name = str(name or "").strip()
        if not name or name.casefold() in seen or not sources:
            return
        url = next((str(s.get("url") or "") for s in sources if str(s.get("url") or "").startswith("http")), "")
        seen.add(name.casefold())
        out.append({"name": name, "source_url": url, **({} if url else {"source": "Tracxn"})})
    for r in (funding or {}).get("rounds") or []:
        for name in [*(r.get("lead_investors") or []), *(r.get("investors") or [])]:
            add(name, r.get("sources") or [])
    for i in (funding or {}).get("investors") or []:
        add(i.get("name"), i.get("sources") or [])
    return {"investors": out}


@app.post("/api/runs/{run_id}/lookup/contacts")
def run_contacts(run_id: int, refresh: bool = False, user: Principal = Depends(current_user)) -> dict:
    """Relevant Siemens contacts for up to three tools recommended by this run's Empower pillar, from the Siemens
    Directory (core/siemens_contacts.py). Declared before the generic lookup route so "contacts" is
    not read as one of its kinds.

    Cached per tool and department, not stored as a company enrichment: who works on a Siemens
    tool does not depend on which startup is being evaluated.
    """
    from core.siemens_contacts import contacts
    res = _run_for(run_id, user)
    empower = ((res.get("assessment") or {}).get("pillars") or {}).get("Empower") or {}
    tool_fit = next((c for c in empower.get("criteria") or [] if c.get("id") == "tool_fit"), {})
    candidates = list(empower.get("recommended_tools") or []) + list(tool_fit.get("catalog") or [])
    tools, seen = [], set()
    for entry in candidates:
        if not isinstance(entry, dict) or not str(entry.get("id", "")).startswith("tool:"):
            continue
        name = str(entry.get("name") or "").strip().casefold()
        if not name or name in seen:
            continue
        tools.append(entry)
        seen.add(name)
        if len(tools) == core.config.SIEMENS_CONTACT_TOOLS:
            break
    return contacts(tools, refresh=refresh)


@app.post("/api/runs/{run_id}/lookup/{kind}")
def run_lookup(run_id: int, kind: Literal["funding", "headcount", "signals", "investor_industry", "customers",
                                          "relations"],
               refresh: bool = False,
               user: Principal = Depends(current_user)) -> dict:
    """Funding rounds with investor profiles, a sourced headcount, or dated momentum signals in the
    company's market (core/traction_lookup.py, core/market_signals.py).

    Served from the database when this company's result was fetched before — by anyone, for any of
    its runs — and searched again only on Refresh. A search runs in the background and the page
    polls for it (api/jobs.in_background): market signals alone took a minute measured.
    """
    from api.jobs import in_background
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    return in_background(f"{user.oid}:{run_id}:{kind}:{int(refresh)}",
                         lambda: _lookup_now(kind, res, company, user, refresh),
                         ready=None if refresh else lambda: _stored_answer(kind, res, company))


# The agents that research a list of names the profile gives them: a stored answer is served only
# while it covers every name now listed. Served whole regardless, a programme the team search found
# after the first research never got researched — its detail stayed empty until someone refreshed.
_NAMED = {"relations": "relations", "customers": "customers"}


def _names_for(kind: str, res: dict, company: str) -> list[str]:
    return _relation_names(res, company) if kind == "relations" else _customer_names(res)


_NOT_FOUND_RETRY = timedelta(days=1)


def _researched(stored: dict, kind: str) -> set[str]:
    """The names a stored answer covers: those it has rows for, and those it was asked about
    (``names``) without finding anything — but the latter only for a day. A programme the agent
    once came back empty on used to stay empty for good, its detail showing nothing but a tag."""
    rows = {str(r.get("name")).casefold() for r in stored.get(_NAMED[kind]) or [] if r.get("name")}
    try:
        age = datetime.now(timezone.utc) - datetime.fromisoformat(str(stored.get("stored_at") or ""))
    except ValueError:
        age = timedelta(0)            # no timestamp (a fresh answer, not yet stored): it is current
    if age > _NOT_FOUND_RETRY:
        return rows
    return rows | {str(n).casefold() for n in stored.get("names") or [] if n}


def _stored_answer(kind: str, res: dict, company: str) -> dict | None:
    stored = store.latest_enrichment(company, kind) or None
    if stored and kind in _NAMED:
        covered = _researched(stored, kind)
        if any(n.casefold() not in covered for n in _names_for(kind, res, company)):
            return None
    return stored


def _agent_llm():
    """The client the profile's research agents use: AGENT_MODEL on the gateway when it is set."""
    from core.config import AGENT_MODEL
    from core.llm import openai_api_key
    return core.LLMClient(model=AGENT_MODEL) if AGENT_MODEL and openai_api_key() else core.LLMClient()


def _investor_names(res: dict, company: str) -> list[str]:
    """Every investor the profile names: the evaluation's, the team search's and the funding
    rounds', in that order, once each. The agent researches these and cannot add to them."""
    team = store.latest_enrichment(company, "team") or {}
    funding = store.latest_enrichment(company, "funding") or {}
    names = [x.get("name") for x in ((res.get("deep_profile") or {}).get("commercial") or {}).get("investors") or []]
    names += [x.get("name") for x in team.get("investors") or []]
    for r in funding.get("rounds") or []:
        names += list(r.get("lead_investors") or []) + list(r.get("investors") or [])
    seen, out = set(), []
    for n in names:
        key = str(n or "").strip().casefold()
        if key and key not in seen:
            seen.add(key)
            out.append(str(n).strip())
    return out[:15]


def _relation_names(res: dict, company: str) -> list[str]:
    """The programmes and partners the profile lists: the team search's, else the evaluation's."""
    team = store.latest_enrichment(company, "team") or {}
    dp = res.get("deep_profile") or {}
    rows = (team.get("programs") or dp.get("programs") or []) + (team.get("partners") or dp.get("partners") or [])
    seen, out = set(), []
    for r in rows:
        name = str((r or {}).get("name") or "").strip()
        if name and name.casefold() not in seen:
            seen.add(name.casefold())
            out.append(name)
    return out[:16]


def _customer_names(res: dict) -> list[str]:
    """The reference customers the profile shows (ui ReferenceCustomers.namedCustomers): the ones the
    traction rubric counted, else the research's named accounts."""
    division = next((d for d in (res.get("traction") or {}).get("divisions") or [] if d.get("id") == "customers"), {})
    counted = [i.get("name") for i in division.get("items") or [] if i.get("counted") and i.get("name")]
    names = counted or [n for n in (res.get("deep_profile") or {}).get("reference_customers") or [] if isinstance(n, str)]
    return [str(n).strip() for n in names if str(n).strip()][:12]


def _lookup_now(kind: str, res: dict, company: str, user: Principal, refresh: bool) -> dict:
    """Search for one lookup and store a real answer: Tracxn first through the reviewer's own
    connection, the model's web search second."""
    from core.market_signals import market_signals
    from core.traction_lookup import funding_details, headcount_details
    profile = res.get("profile") or {}
    llm = core.LLMClient()
    tracxn = tracxn_client_for(user, llm)
    website = str(profile.get("website") or "")
    if kind == "signals":
        from core.market_signals import merge_signals
        # Signals start from an understanding of the market, which needs the run's own research.
        out = market_signals(company, run=res, website=website, llm=llm, tracxn=tracxn, refresh=refresh)
        # A Refresh adds to what was stored instead of replacing it: a signal the last search found
        # and this one missed is still a signal, so the page keeps it, marked by when it was found.
        if out.get("provider") in ("tracxn", "web"):
            out = merge_signals(out, store.latest_enrichment(company, "signals"), out.get("retrieved_at", ""))
    elif kind == "investor_industry":
        # The Team & ecosystem agent: each investor's money across the company's industry.
        from core.traction_lookup import investor_industry_details
        own = (store.latest_enrichment(company, "funding") or {}).get("rounds") or []
        out = investor_industry_details(company, _investor_names(res, company), own_rounds=own, website=website,
                                        niche=str((res.get("trend") or {}).get("niche") or ""),
                                        llm=_agent_llm(), tracxn=tracxn, refresh=refresh)
    elif kind in _NAMED:
        # The ecosystem agent (programmes and awards, partners) or the customer agent: what each one
        # is and does with the startup. Without a refresh only the names the stored answer has not
        # covered are researched, and merged into it.
        from core.traction_lookup import customer_details, relation_details
        fetch = relation_details if kind == "relations" else customer_details
        names = _names_for(kind, res, company)
        stored = None if refresh else store.latest_enrichment(company, kind)
        todo = [n for n in names if n.casefold() not in _researched(stored, kind)] if stored else names
        if stored and not todo:
            return stored
        out = fetch(company, todo, website=website, llm=_agent_llm(), tracxn=tracxn, refresh=refresh)
        if stored and out.get("provider") in ("tracxn", "web"):
            rows = stored.get(_NAMED[kind]) or []
            have = {r["name"].casefold() for r in rows}
            out = {**stored, **{k: v for k, v in out.items() if k not in (_NAMED[kind], "sources")},
                   _NAMED[kind]: rows + [r for r in out.get(_NAMED[kind]) or [] if r["name"].casefold() not in have],
                   "sources": (stored.get("sources") or []) + [x for x in out.get("sources") or []
                                                               if x not in (stored.get("sources") or [])]}
        if out.get("provider") in ("tracxn", "web"):
            out["names"] = sorted({*_researched(stored or {}, kind), *(n.casefold() for n in todo)}) if stored else names
    else:
        fetch = funding_details if kind == "funding" else headcount_details
        out = fetch(company, website=website, llm=llm, tracxn=tracxn, refresh=refresh)
    # Only a real answer is kept: "no model", "timed out" or a signals search with a failed domain
    # would otherwise be served back as if it were the finding.
    if out.get("provider") in ("tracxn", "web") and "failed" not in (out.get("domains") or {}).values():
        store.save_enrichment(company, kind, out, user_oid=user.oid)
    return out


@app.get("/api/admin/token-usage")
def admin_token_usage(limit: int = 100, user: Principal = Depends(require_admin)) -> dict:
    """Tokens per evaluation, newest first: the cost side of every research run."""
    return store.token_usage_runs(max(1, min(int(limit), 500)))


@app.get("/api/admin/token-usage/{run_id}")
def admin_token_usage_run(run_id: int, user: Principal = Depends(require_admin)) -> dict:
    """One run's model calls — stage, model, tokens, time, attempts — in the order they finished."""
    return {"run_id": run_id, "calls": store.token_usage_log(run_id)}


@app.get("/api/admin/tool-checks")
def admin_tool_checks(status: str | None = "not_found", user: Principal = Depends(require_admin)) -> dict:
    """Siemens catalog tools Empower recommended and a web search checked — by default the ones it
    could NOT find, which are the catalog rows worth a reviewer's look."""
    return {"tools": store.list_tool_checks(status or None)}


@app.get("/api/runs/{run_id}/departments")
def run_departments(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """For each department: this company's saved run and whether it is current.

    What the profile's department switch reads. A department with no current run is listed with
    run_id None, and the page offers an explicit assessment rather than showing another
    department's result in its place.
    """
    res = _run_for(run_id, user)
    from api.interests import profiles
    company = str(res.get("company", ""))
    if run_id < 0:
        saved = {}
        for d in profiles(user)["departments"]:
            r = workspace.private_latest(user.oid, company, d["id"])
            if r:
                saved[d["id"]] = {"run_id": r.get("run_id"),
                                  "assessment_key": (r.get("assessment") or {}).get("assessment_key")}
    else:
        saved = {r["department_id"]: r for r in store.company_department_runs(company) if r["department_id"]}
    out = []
    for d in profiles(user)["departments"]:
        s = saved.get(d["id"]) or {}
        out.append({"id": d["id"], "label": d["label"], "demo": d["demo"], "run_id": s.get("run_id"),
                    "current": bool(s) and s.get("assessment_key") == _current_key(d)})
    return {"company": company, "department_id": (res.get("department") or {}).get("id"),
            "legacy": not res.get("department"), "departments": out}


@app.post("/api/runs/{run_id}/departments/{department_id}")
def run_assess_department(run_id: int, department_id: str, user: Principal = Depends(current_user)) -> dict:
    """Assess this run's startup for another department, reusing its research, as a NEW run.

    Idempotent against the current version: when a current run for that department already
    exists it is returned rather than recomputed.
    """
    res = _run_for(run_id, user)
    dep = _department(department_id, user)
    key = _current_key(dep)
    company = str(res.get("company", ""))
    existing = (workspace.private_latest(user.oid, company, dep["id"], key) if run_id < 0
                else store.latest_department_run(company, dep["id"], key))
    if existing:
        return existing
    from core.pipeline import assess_department
    new = assess_department(res, dep)
    from datetime import datetime, timezone
    new["run_created_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if run_id < 0:
        return workspace.private_save(user.oid, company, new)
    new["run_id"] = store.save_run(new, aliases=[company])
    store.record_search(user.as_reviewer(), company, company_name=company,
                        run_id=new["run_id"], served_from="research")
    return new


@app.delete("/api/runs/{run_id}")
def run_delete(run_id: int) -> dict:
    if not store.delete_run(run_id):
        raise HTTPException(status_code=404, detail=f"Run {run_id} not found.")
    return {"deleted": run_id}


@app.post("/api/runs/{run_id}/override")
def override_run(run_id: int, body: OverrideBody,
                 user: Principal = Depends(current_user)) -> dict:
    """Reviewer override of the routing decision. The automated result is preserved;
    the change, its reason, and supporting evidence are logged for audit.

    The reviewer comes from the session, never from the body. This used to be a free-text
    field, which meant a partnership decision could be attributed to anyone who had not
    made it."""
    raise HTTPException(410, "Routing overrides have been retired.")


@app.get("/api/runs/{run_id}/audit")
def run_audit(run_id: int) -> dict:
    return {"overrides": store.list_overrides(run_id)}


@app.get("/api/challenges")
def challenges() -> dict:
    return {"challenges": load_challenges()}


@app.patch("/api/challenges/{index}")
def challenge_status(index: int, body: ChallengeStatusBody,
                     user: Principal = Depends(current_user)) -> dict:
    """Innovation-team approval control over submitted problems."""
    rec = set_challenge_status(index, body.status, user.name,
                               reviewer_oid=user.oid)
    if rec is None:
        raise HTTPException(status_code=404, detail=f"Challenge {index} not found.")
    return rec


def _chat_thread(user: Principal, run_id: int | None) -> tuple[str, dict | None]:
    """(thread key, the run in focus). One conversation per company, not per run, so re-evaluating
    a startup resumes its thread; "" is the dock with no startup open."""
    if run_id is None:
        return "", None
    res = workspace.private_get(user.oid, run_id) if run_id < 0 else store.get_run(run_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Run {run_id} not found.")
    return str(res.get("company", "")).strip().casefold(), res


@app.get("/api/my/chat")
def my_chat(run_id: int | None = None, user: Principal = Depends(current_user)) -> dict:
    """This reviewer's stored conversation about the run's company (or the general one)."""
    key, _ = _chat_thread(user, run_id)
    return {"messages": store.get_chat(user.oid, key)}


@app.delete("/api/my/chat")
def my_chat_clear(run_id: int | None = None, user: Principal = Depends(current_user)) -> dict:
    key, _ = _chat_thread(user, run_id)
    return {"cleared": store.clear_chat(user.oid, key)}


def _zorro_reply(out: dict, user: Principal, company: str, canvas_target: int | None = None) -> dict:
    """Zorro may end a reply with a SET_FIELD line when the reviewer asked him to set one of the
    profile's figures. It is applied here for that reviewer alone (store.my_fields) — never to the
    run, never to anyone else's view, never to a score — and the reply says what was saved."""
    answer = out.get("answer", "")
    # Out of scope: the marker the prompt asks for becomes the one fixed refusal, with nothing else.
    if answer.strip().startswith(core.chat.ZORRO_OFF_TOPIC):
        return {**out, "answer": core.chat.ZORRO_REFUSAL, "evidence": [], "provider": "zorro", "refused": True}
    text, action = core.chat.zorro_action(answer)
    text, canvas = core.chat.zorro_canvas(text)
    text, email = core.chat.zorro_email(text)
    text, team = core.chat.zorro_team(text)
    out = {**out, "answer": text}
    if team and company:
        # The reviewer's own change to Team & ecosystem: their view alone, never the run or a score.
        out["team_saved"] = store.set_my_team(user.oid, company, **team)
        out["team"] = store.list_my_team(user.oid, company)
    if email:
        # A draft for the reviewer to open in their own mail client; nothing is sent from here.
        out["email"] = core.chat.email_with_sources(email, out.get("evidence") or [])
    if action and company:
        out["saved"] = store.set_my_field(user.oid, company, **action)
        out["fields"] = store.list_my_fields(user.oid, company)
    # A table or chart goes on the reviewer's canvas only with the sources its reply cites: a figure
    # drawn without one would be the one thing this app must never show. A row of the app's own
    # databases is cited by its page in the app (core/db_search.cite_rows), which is a source too.
    sources = [e for e in out.get("evidence") or [] if core.chat.citable(e.get("url"))]
    if canvas and company and sources:
        spec = {**canvas, "sources": sources[:6]}
        updated = store.update_canvas(user.oid, company, canvas_target, spec) if canvas_target else None
        out["canvas_item"] = updated or store.add_canvas(user.oid, company, spec)
    elif canvas:
        # Said, never silent: a reviewer who asked for a chart and saw nothing drawn had no way to know why.
        out["canvas_note"] = ("Not drawn on your canvas: no source came back for its figures. Ask again, "
                              "or ask for the figures with their sources first.")
    return out


@app.get("/api/runs/{run_id}/my-team")
def my_team(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """This reviewer's own changes to the company's Team & ecosystem, made through Zorro."""
    res = _run_for(run_id, user)
    return {"team": store.list_my_team(user.oid, str(res.get("company", "")))}


@app.delete("/api/runs/{run_id}/my-team/{list_name}/{name}")
def my_team_clear(run_id: int, list_name: Literal["investors", "programmes", "partners", "customers"], name: str,
                  user: Principal = Depends(current_user)) -> dict:
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    store.clear_my_team(user.oid, company, list_name, name)
    return {"team": store.list_my_team(user.oid, company)}


@app.get("/api/runs/{run_id}/canvas")
def my_canvas(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """The tables and charts this reviewer asked Zorro for on this company's profile."""
    res = _run_for(run_id, user)
    return {"items": store.list_canvas(user.oid, str(res.get("company", "")))}


class CanvasStyleBody(BaseModel):
    type: Literal["table", "bar", "line"] | None = None
    color_by: Literal["series", "category"] | None = None
    highlight: str | None = Field(None, max_length=60)
    sort: Literal["", "desc", "asc"] | None = None
    title: str | None = Field(None, min_length=1, max_length=120)


@app.patch("/api/runs/{run_id}/canvas/{item_id}")
def my_canvas_restyle(run_id: int, item_id: int, body: CanvasStyleBody, user: Principal = Depends(current_user)) -> dict:
    """Restyle a chart in place — type, colours, highlight, order, title — with no model call: how a
    chart is drawn is the reviewer's to change; what it says is Zorro's, from sources."""
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    item = next((i for i in store.list_canvas(user.oid, company) if i["id"] == item_id), None)
    if item is None:
        raise HTTPException(404, "No such chart on your canvas.")
    patch = body.model_dump(exclude_none=True)
    restyled = core.chat.canvas_restyle({k: v for k, v in item.items() if k not in ("id", "created_at")}, patch)
    if restyled is None:
        raise HTTPException(422, "That change does not fit this chart.")
    return {"item": store.update_canvas(user.oid, company, item_id, restyled)}


@app.delete("/api/runs/{run_id}/canvas/{item_id}")
def my_canvas_delete(run_id: int, item_id: int, user: Principal = Depends(current_user)) -> dict:
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    store.delete_canvas(user.oid, company, item_id)
    return {"items": store.list_canvas(user.oid, company)}


@app.get("/api/runs/{run_id}/my-fields")
def my_fields(run_id: int, user: Principal = Depends(current_user)) -> dict:
    """The figures this reviewer set for themselves on this company's profile, through Zorro."""
    res = _run_for(run_id, user)
    return {"fields": store.list_my_fields(user.oid, str(res.get("company", "")))}


@app.delete("/api/runs/{run_id}/my-fields/{field}")
def my_field_clear(run_id: int, field: str, user: Principal = Depends(current_user)) -> dict:
    res = _run_for(run_id, user)
    company = str(res.get("company", ""))
    store.clear_my_field(user.oid, company, field)
    return {"fields": store.list_my_fields(user.oid, company)}


@app.post("/api/ask")
def ask(body: AskBody, user: Principal = Depends(current_user)) -> dict:
    """The assistant: the evaluation in focus first, then the reviewer's own Tracxn connection,
    then the model's web search (core.chat.chat_assistant).

    The question and its answer are added to the reviewer's thread here rather than by the
    browser, so an answer that lands after the reviewer navigated away or reloaded is still there
    when they come back."""
    company, brief, facts = "", "", None
    thread, res = _chat_thread(user, body.run_id)
    if res is not None:
        company = str(res.get("company", ""))
        # What the evaluation already researched, as citable facts: the assistant answers from
        # these first and searches only for what they do not cover.
        brief, facts = run_brief(res)
    llm = core.LLMClient()
    tracxn = tracxn_client_for(user, llm)
    # Tracxn answers are licensed to this reviewer, and a private run is theirs alone; neither
    # may be served to someone else from the shared model cache.
    private = tracxn is not None or (body.run_id is not None and body.run_id < 0)
    token = core.web.set_cache_private(True) if private else None
    try:
        # Zorro may also query the shared research tables (read-only, through core/db_search.py's
        # views); nothing a reviewer owns or did is readable there.
        out = core.chat_assistant(body.question, llm=llm, tracxn=tracxn, context_company=company,
                                  context_brief=brief, history=[t.model_dump() for t in body.history],
                                  run_facts=facts, persona=body.persona,
                                  research_db=store.DB_PATH if body.persona == "zorro" else None)
    finally:
        if token is not None:
            core.web.reset_cache_private(token)
    if body.persona == "zorro":
        return _zorro_reply(out, user, company, body.canvas_target)
    try:
        store.append_chat(user.oid, thread, [
            {"role": "user", "text": body.question},
            {"role": "assistant", "text": out.get("answer", ""), "source": out.get("source"),
             "provider": out.get("provider"), "note": out.get("note"), "evidence": out.get("evidence")}])
    except Exception:                                # noqa: BLE001 — losing history must not lose the answer
        log.warning("[ask] could not store the conversation turn", exc_info=True)
    return out


# ── PDF management (S3-backed) ────────────────────────────────────────────────

@app.get("/api/pdfs")
def list_pdfs() -> dict:
    """List all pitch PDFs stored in S3."""
    return {"pdfs": _s3.list_pdfs()}


@app.post("/api/pdfs/upload")
async def upload_pdf(file: UploadFile = File(...)) -> dict:
    """Upload a pitch PDF to S3."""
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are accepted.")
    import tempfile, shutil, pathlib
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        shutil.copyfileobj(file.file, tmp)
        tmp_path = tmp.name
    try:
        key = _s3.upload_pdf(tmp_path, file.filename)
        if not key:
            raise HTTPException(status_code=500, detail="S3 upload failed — check credentials.")
    finally:
        pathlib.Path(tmp_path).unlink(missing_ok=True)
    return {"key": key, "filename": file.filename}


@app.delete("/api/pdfs/{filename}")
def delete_pdf(filename: str) -> dict:
    """Delete a pitch PDF from S3."""
    if not _s3.delete_pdf(filename):
        raise HTTPException(status_code=404, detail=f"PDF '{filename}' not found in S3.")
    return {"deleted": filename}


@app.get("/api/pdfs/{filename}/url")
def pdf_url(filename: str) -> dict:
    """Get a pre-signed download URL for a PDF stored in S3."""
    url = _s3.presigned_url(filename)
    if not url:
        raise HTTPException(status_code=404, detail=f"PDF '{filename}' not found or S3 unavailable.")
    return {"url": url, "filename": filename}


# ── Static file serving (single-container production mode) ───────────────────
_STATIC_DIR = pathlib.Path(__file__).resolve().parent.parent / "static"
if (_STATIC_DIR / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(_STATIC_DIR / "assets")), name="assets")

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        file = _STATIC_DIR / full_path
        if file.is_file():
            return FileResponse(str(file))
        return FileResponse(str(_STATIC_DIR / "index.html"))
