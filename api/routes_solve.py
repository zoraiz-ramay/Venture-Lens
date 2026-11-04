"""Solve a Problem's follow-ups: refine a finished search, and ask about its shortlist.

Both read the search from the reviewer's own job record (api/jobs.py, keyed on their oid), never
from the request body. The browser names a job and a choice; it cannot hand the server a shortlist
of its own to rank, or facts of its own to be cited back as researched.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import core
from core.solve import refine, shortlist_facts
from api import jobs, store
from api.auth import Principal, current_user, sessions
from api.tracxn import client_for as tracxn_client_for

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/solve", tags=["workspace"])

# Headline facts an earlier evaluation can add to a candidate, by profile column.
_RUN_FACTS = (("hq", ("hq",)), ("founded", ("founded_year",)),
              ("employees", ("employees_count", "employee_band")), ("funding", ("funding",)))


class RefineBody(BaseModel):
    # facet id -> chosen option; core.solve.refined_brief keeps only options the search offered.
    answers: dict[str, str] = Field(default_factory=dict, max_length=6)
    note: str = Field("", max_length=300)


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(..., max_length=4000)


class ShortlistAskBody(BaseModel):
    question: str = Field(..., min_length=2, max_length=2000)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    ids: list[str] = Field(default_factory=list, max_length=20)


def _candidates(result: dict) -> list[dict]:
    return [c for key in ("applicants", "market", "market_found")
            for c in result.get(key) or [] if isinstance(c, dict)]


def attach_runs(result: dict) -> None:
    """Link each candidate to an evaluation that already exists, and borrow its headline facts.

    A read only — nothing is researched. A fact the candidate already has (an applicant's own
    answer) is kept; the evaluation fills blanks, labelled as coming from it.
    """
    seen: dict = {}
    for c in _candidates(result):
        key = c["name"].casefold()
        try:
            ref = seen[key] if key in seen else seen.setdefault(key, store.run_ref_for(c["name"]))
        except Exception:                                   # noqa: BLE001 — a lookup never fails a search
            log.warning("[solve] run lookup failed for %s", c["name"], exc_info=True)
            ref = seen[key] = None
        if not ref:
            continue
        c["run_id"], c["evaluated_at"] = ref["run_id"], ref["created_at"]
        facts = c.setdefault("facts", {})
        for fact, columns in _RUN_FACTS:
            value = next((str(ref["profile"].get(col) or "").strip() for col in columns
                          if str(ref["profile"].get(col) or "").strip()), "")
            if value and fact not in facts:
                facts[fact] = {"value": value, "source": "evaluation"}


def _search(user: Principal, job_id: str) -> tuple[str, dict]:
    key = jobs._key(user.oid, job_id)
    record = sessions().get(key)
    if not record or record.get("kind") != "solve" or record.get("status") != "complete" or not record.get("result"):
        raise HTTPException(404, "This search has expired or has not finished. Start it again.")
    return key, record


def _private(result: dict) -> bool:
    # Tracxn rows are licensed to this reviewer; a completion that read them stays out of the
    # shared cache, exactly as the search that fetched them did.
    market = result.get("market")
    return (any(c.get("source") == "tracxn" for c in _candidates(result))
            or (isinstance(market, dict) and bool(market.get("companies"))))


@router.post("/{job_id}/refine")
def refine_search(job_id: str, body: RefineBody, user: Principal = Depends(current_user)) -> dict:
    """Re-rank a finished search with the facets the reviewer picked. No new market search."""
    from api.main import applications_catalog
    key, record = _search(user, job_id)
    current = record["result"]
    # The first refinement keeps what the search originally found, so dropping every chip goes
    # back to it and a looser refinement can re-admit a market candidate a stricter one dropped.
    unrefined = current.get("unrefined") or {k: current.get(k) for k in ("applicants", "market", "retrieval")}
    base = {**current, **unrefined, "unrefined": unrefined}
    if not any((body.answers or {}).values()) and not body.note.strip():
        result = {**base, "refinement": None}
    else:
        llm = core.LLMClient(model=os.getenv("SCOUTING_LLM_MODEL", ""))
        token = core.web.set_cache_private(True) if _private(base) else None
        try:
            result = refine(base, body.answers, body.note, llm, applications_catalog())
        finally:
            if token is not None:
                core.web.reset_cache_private(token)
        attach_runs(result)
    record.update(result=result, updated_at=time.time())
    sessions().put(key, record, jobs.TTL)
    return result


@router.post("/{job_id}/ask")
def ask_shortlist(job_id: str, body: ShortlistAskBody, user: Principal = Depends(current_user)) -> dict:
    """A follow-up about the shortlist: answered from what the search found first, then the
    reviewer's Tracxn, then the model's web search (core.chat.chat_assistant)."""
    _, record = _search(user, job_id)
    result = record["result"]
    wanted = set(body.ids)
    if result.get("kind") == "answer":
        from core.ask import answer_facts
        facts = answer_facts(result, body.ids)
        listed = ((result.get("siemens") or {}).get("records") or []) + ((result.get("market") or {}).get("companies") or [])
        about = f'the startups listed in answer to "{str(result.get("question", ""))[:200]}"'
    else:
        facts = shortlist_facts(result, body.ids)
        listed = (result.get("applicants") or []) + (result.get("market") or [])
        about = f'the startups shortlisted for the problem "{str(result.get("problem", ""))[:200]}"'
    names = list(dict.fromkeys(c["name"] for c in listed if not wanted or c.get("id") in wanted))
    subject = f"{about}: " + ", ".join(names[:18])
    llm = core.LLMClient()
    tracxn = tracxn_client_for(user, llm)
    token = core.web.set_cache_private(True) if tracxn is not None or _private(result) else None
    try:
        return core.chat_assistant(body.question, llm=llm, tracxn=tracxn, history=[t.model_dump() for t in body.history],
                                   run_facts=facts, facts_subject=subject)
    finally:
        if token is not None:
            core.web.reset_cache_private(token)


# ----------------------------------------------------------------- questions, not only problems
# Count, list and lookup questions (core/ask.py). A find question keeps the ranked shortlist
# above; the planner only decides which path a question takes, and the numbers an answer shows
# are counted in code from the records it lists.
ANSWER_INTENTS = ("count", "list")
_records_cache: dict = {}
_records_lock = threading.Lock()


def plan_for(problem: str, llm) -> dict | None:
    """The question's plan, or None for a plain problem statement (no model call spent on it)."""
    from core import ask
    if ask.quick_intent(problem) == "find":
        return None
    plan = ask.plan_question(problem, llm)
    return None if plan.get("intent") in ("find", "compare") else plan


def siemens_records(applications: dict) -> list[dict]:
    """Siemens' own records — applications, evaluated companies, Xcelerator — built once per change
    of any of them, not per question: reading every stored run is the slow part."""
    from core import ask, catalogs
    xcelerator = catalogs.xcelerator_catalog()
    key = (applications.get("checksum"), xcelerator.get("checksum"), store.runs_signature())
    with _records_lock:
        if _records_cache.get("key") != key:
            _records_cache.update(key=key, records=ask.records_from_sources(
                applications, xcelerator, store.latest_company_runs()))
        return _records_cache["records"]


def run_question(problem: str, plan: dict, *, user: Principal, llm, tracxn, applications: dict,
                 on_partial=None) -> dict:
    from core import ask, catalogs
    emit = on_partial or (lambda section, data: None)
    emit("plan", {"plan": plan})
    if plan["intent"] == "lookup":
        token = core.web.set_cache_private(True) if tracxn is not None else None
        try:
            answer = core.chat_assistant(problem, llm=core.LLMClient(), tracxn=tracxn)
        finally:
            if token is not None:
                core.web.reset_cache_private(token)
        return {"kind": "lookup", "question": problem, "intent": "lookup", "plan": plan, "answer": answer,
                "private": tracxn is not None}
    token = core.web.set_cache_private(True) if tracxn is not None else None
    try:
        result = ask.answer_question(problem, plan, llm=llm, applications=applications,
                                     xcelerator=catalogs.xcelerator_catalog(), run_results=[],
                                     records=siemens_records(applications), tracxn=tracxn, on_partial=emit)
    finally:
        if token is not None:
            core.web.reset_cache_private(token)
    return result


def _answer(user: Principal, job_id: str) -> tuple[str, dict]:
    key, record = _search(user, job_id)
    if record["result"].get("kind") != "answer":
        raise HTTPException(409, "Only a count or list answer can be narrowed.")
    return key, record


class NarrowBody(BaseModel):
    text: str = Field("", max_length=300)
    filters: dict = Field(default_factory=dict)


@router.post("/{job_id}/narrow")
def narrow_answer(job_id: str, body: NarrowBody, user: Principal = Depends(current_user)) -> dict:
    """Filter a finished answer's own records in code. Searches nothing: the count stays the
    count of what was found, and a cleared filter gives the original back."""
    from core import ask
    key, record = _answer(user, job_id)
    llm = core.LLMClient(model=os.getenv("SCOUTING_LLM_MODEL", "")) if body.text.strip() else None
    result = ask.narrow(record["result"], text=body.text, filters=body.filters or None, llm=llm)
    record.update(result=result, updated_at=time.time())
    sessions().put(key, record, jobs.TTL)
    return result


class VerifyBody(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=10)
    limit: int = Field(10, ge=1, le=10)


@router.post("/{job_id}/verify")
def verify_market(job_id: str, body: VerifyBody, user: Principal = Depends(current_user)) -> dict:
    """Check market companies for a Siemens relationship on the web, ten at most, on request.
    Only an engagement with a linked source counts, and the Siemens-records count never changes."""
    from core.ask_present import verify_market as verify
    key, record = _answer(user, job_id)
    # The names came from the reviewer's Tracxn: the searches stay out of the shared cache.
    token = core.web.set_cache_private(True)
    try:
        result = verify(record["result"], ids=body.ids or None, limit=body.limit)
    finally:
        core.web.reset_cache_private(token)
    record.update(result=result, updated_at=time.time())
    sessions().put(key, record, jobs.TTL)
    return result


class DetailsBody(BaseModel):
    id: str = Field(..., min_length=1, max_length=200)


@router.post("/{job_id}/details")
def company_details(job_id: str, body: DetailsBody, user: Principal = Depends(current_user)) -> dict:
    """One listed company's GlassDollar profile, on request. The company is looked up from the
    reviewer's own job, never from the request, and one at a time: the API is rate-limited."""
    from core import glassdollar_api
    _, record = _search(user, job_id)
    result = record["result"]
    pool = ((result.get("siemens") or {}).get("records") or []) + ((result.get("market") or {}).get("companies") or []
                                                                  if isinstance(result.get("market"), dict) else [])
    pool += _candidates(result)
    company = next((c for c in pool if isinstance(c, dict) and c.get("id") == body.id), None)
    if company is None:
        raise HTTPException(404, "That company is not part of this search.")
    return {"id": body.id, **glassdollar_api.lookup_details(company.get("name", ""), company.get("website", ""))}
