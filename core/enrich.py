"""Fact collection (with provenance) from the DB row and, optionally, the web."""
from __future__ import annotations

import logging
from typing import Optional

import pandas as pd

from .provenance import Fact
from .web import ddg_search, _ddg_many, fetch_site_text
from .data import extract_pdf_text, _resolve_pdf
from .text import _split_list

log = logging.getLogger(__name__)


def _verify_claim(claim: str, company: str) -> Optional[Fact]:
    """Light verification: corroborate a claim via a DDG query."""
    if not claim.strip():
        return None
    hits = ddg_search(f"{company} {claim}", max_results=3)
    if hits:
        top = hits[0]
        return Fact(key=f"verify:{claim}", value=top.get("title", ""),
                    source_url=top.get("href", ""), method="ddg_search",
                    confidence=0.7, verified=True)
    return Fact(key=f"verify:{claim}", value="no corroboration found",
                method="ddg_search", confidence=0.3, verified=False)


def enrich(row: pd.Series, do_web: bool = True) -> dict:
    """Collect facts (with provenance) from the DB row and, optionally, the web.

    The three parts run one after another here. The pipeline runs them itself instead
    (core/pipeline.py), concurrently and each as soon as its inputs exist, because the summary,
    fit, profile and trend branches need only the first and used to wait for all three."""
    local = enrich_local(row)
    return combine(local, search_web(row) if do_web else None, fetch_site(row) if do_web else None)


def enrich_local(row: pd.Series) -> dict:
    """The free part: the database row's own facts and the pitch deck's text. No network."""
    facts: list[Fact] = []
    company = str(row.get("company_name", "")).strip()

    def db_fact(col, key=None, conf=0.5):
        val = str(row.get(col, "")).strip()
        if val:
            facts.append(Fact(key=key or col, value=val, method="tracxn_mcp" if row.get("tracxn_id") else "glassdollar_db",
                              source_url="https://platform.tracxn.com/mcp" if row.get("tracxn_id") else "GlassDollar", confidence=conf, verified=False))

    for col, key in [("hq", "hq"), ("founded_year", "founded_year"),
                     ("employees_count", "employees"), ("funding", "funding"),
                     ("customers", "customers"), ("website", "website"),
                     ("linkedin_url", "linkedin"), ("crunchbase_url", "crunchbase")]:
        db_fact(col, key, conf=0.55)

    pitch_pdf = ""
    if str(row.get("has_pdf", "")).lower() in ("true", "1", "yes"):
        pdf_path_raw = str(row.get("pdf_local_path", ""))
        resolved = _resolve_pdf(pdf_path_raw)
        log.info("[enrich] PDF for %s: raw=%r resolved=%r", company, pdf_path_raw[:60], resolved[:60] if resolved else "")
        pitch_pdf = extract_pdf_text(resolved)
        if pitch_pdf:
            facts.append(Fact(key="pitch_deck", value=f"{len(pitch_pdf)} chars extracted",
                              method="pitch_pdf", source_url=str(row.get("pdf_filename", "")),
                              confidence=0.6, verified=True))
    return {"company": company, "facts": facts, "pitch_pdf": pitch_pdf}


def search_web(row: pd.Series) -> dict:
    """Enrichment's DuckDuckGo wave: {"web": {query key: hits}, "facts", "search_stats"}."""
    facts: list[Fact] = []
    company = str(row.get("company_name", "")).strip()
    web = {}
    search_stats: dict = {}
    if company:
        domain = str(row.get("domain", "")).strip()
        hq = str(row.get("hq", "")).strip()
        country = hq.split(",")[-1].strip() if hq else ""
        queries = {
            "funding_web": f"{company} funding round amount raised investors",
            "founders_web": f"{company} founders team background",
            "location_web": f"{company} headquarters location {country}".strip(),
            "employees_web": f"{company} number of employees headcount",
            "customers_web": f"{company} customers clients case study",
            "competitors_web": f"{company} competitors alternatives",
            "ecosystem_web": f"{company} ecosystem partner network member accelerator",
            "partnerships_web": f"{company} partnership collaboration strategic partner",
            "news_web": f"{company} {domain} news".strip(),
            "crunchbase_web": f"{company} crunchbase founded funding stage pre-seed seed series",
            # ---- commercial posture -------------------------------------------------------
            # The evidence the pillar and SFS gates read (core/programs.py). Connect asks whether
            # the offering is purchasable, deployable as a service, API-exposed and
            # security-certified — the Xcelerator Marketplace publishes those as hard onboarding
            # requirements — and SFS asks whether there is an asset or a cash flow to underwrite.
            # None of it was collected anywhere, so both decisions were being taken from the pitch
            # text alone, which is the startup describing itself.
            "pricing_web": f"{company} pricing plans license cost subscription buy",
            "security_web": f"{company} ISO 27001 IEC 62443 SOC 2 security certification compliance",
            "api_web": f"{company} API developer documentation SDK integration",
            "deployment_web": f"{company} cloud edge on-premise SaaS deployment architecture",
            "marketplace_web": f"{company} marketplace listing reseller partner program available",
            "investors_web": f"{company} investors led by round participated venture capital",
            # Revenue is a quarter of the traction rubric (core/traction.py) and nothing searched
            # for it: the only revenue evidence was whatever a pricing page happened to say.
            "revenue_web": f"{company} revenue ARR annual turnover million",
            # A startup selling hardware often has no published revenue but publishes pre-orders,
            # an order backlog or units shipped — the sales a reviewer estimates revenue from.
            "sales_web": f"{company} pre-orders orders backlog units sold shipped reservations purchase order",
        }
        if country:
            queries["country_vc_web"] = f"venture capital funding {country} startups 2025"
        # Build the per-customer verification queries and run EVERYTHING in one concurrent wave
        # (single bounded deadline) so enrichment + verification finish together, fast.
        custs = _split_list(str(row.get("customers", "")) or str(row.get("Reference customers", "")))
        all_q = dict(queries)
        for i, c in enumerate(custs):
            all_q[f"__cust__{i}"] = f"{company} {c}"
        # Track how much of the wave actually came back: a throttled query is indistinguishable
        # downstream from "the web knows nothing", so without this a partial run looks identical
        # to a genuinely thin company — and reruns of the same startup silently disagree.
        # The deadline scales with the wave, deliberately. _ddg_many's own docstring is explicit
        # that too tight a budget turns throttling into silently missing fields, and this wave grew
        # from ~11 queries to ~17 when the commercial-posture searches were added. The semaphore
        # caps concurrency at 10 whatever we ask for — raising it would just burst DuckDuckGo into
        # rate-limiting us — so a longer wave means a second batch, and the deadline has to cover it.
        results = _ddg_many(all_q, max_results=4, overall_timeout=55.0, stats=search_stats)
        if search_stats.get("timed_out"):
            log.warning("[enrich] %s: %d/%d web queries abandoned at the deadline",
                        company, search_stats["timed_out"], search_stats["requested"])
        # When a query was replayed from cache rather than searched, the Fact is dated to the
        # search that actually produced it. Without this, `retrieved_at` was stamped at Fact
        # construction and so read "now" on every run — which made `freshness_days` a stored
        # constant zero that decays into a lie, and hid the fact that a re-evaluation can be
        # reasoning over results up to a week old.
        replayed = search_stats.get("cached_at") or {}
        web = {k: results.get(k, []) for k in queries}
        for key in queries:
            hits = web.get(key, [])
            if hits:
                facts.append(Fact(key=key, value=hits[0].get("title", ""),
                                  source_url=hits[0].get("href", ""), method="ddg_search",
                                  confidence=0.65, verified=True,
                                  **({"retrieved_at": replayed[key]} if key in replayed else {})))
        # reference-customer verification (anti-gaming feeds traction)
        for i, c in enumerate(custs):
            ckey = f"__cust__{i}"
            hits = results.get(ckey, [])
            if hits:
                top = hits[0]
                facts.append(Fact(key=f"verify:{c}", value=top.get("title", ""),
                                  source_url=top.get("href", ""), method="ddg_search",
                                  confidence=0.7, verified=True,
                                  **({"retrieved_at": replayed[ckey]} if ckey in replayed else {})))
            else:
                facts.append(Fact(key=f"verify:{c}", value="no corroboration found",
                                  method="ddg_search", confidence=0.3, verified=False))
    return {"web": web, "facts": facts, "search_stats": search_stats}


def fetch_site(row: pd.Series) -> dict:
    """The company's own pages: {"site": {path: text}, "facts"}. Needs only the row's website."""
    facts: list[Fact] = []
    company = str(row.get("company_name", "")).strip()
    # Direct fetch of the company's OWN site (about/partners/ecosystem/...). DuckDuckGo
    # misses a lot of a startup's own pages, so ecosystem/partnership facts that live only
    # on the site (the phena.tech case) never surface via search alone. SSRF-guarded in web.py.
    site: dict = {}
    if company:
        site_src = str(row.get("website", "") or row.get("domain", "")).strip()
        if site_src:
            try:
                site = fetch_site_text(site_src)
            except Exception:
                site = {}
            for path, text in site.items():
                if text:
                    facts.append(Fact(key=f"site:{path}", value=text[:280],
                                      source_url=site_src, method="site_fetch",
                                      confidence=0.6, verified=True))

    return {"site": site, "facts": facts}


def combine(local: dict, searched: dict | None, site: dict | None) -> dict:
    """The enrichment dict as `enrich` has always returned it, facts in the same order (row, web,
    site): verification's prompt is built from them, so a different order is a different prompt."""
    searched, site = searched or {}, site or {}
    return {"company": local["company"],
            "facts": local["facts"] + searched.get("facts", []) + site.get("facts", []),
            "pitch_pdf": local["pitch_pdf"], "web": searched.get("web", {}),
            "site": site.get("site", {}), "search_stats": searched.get("search_stats", {})}
