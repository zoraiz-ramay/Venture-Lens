"""Partner API: an external platform sends a research topic and gets back up to ten startups.

Authenticated by API key in SecurityMiddleware (api/security.py), never by a session. The answer
is researched through the engine's web search — the Siemens gateway search where it is configured
(core.web.search_backend) — and nothing else (core.solve.research_topic): applications, Tracxn,
stored evaluations and the challenge library are Siemens' or a reviewer's, never a partner's.

Keys are issued and revoked by an admin through /api/admin/partner-keys, behind the usual session.
"""
from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

import core
from core import llm as llm_mod
from core.solve import PARTNER_LIMIT, research_topic
from api import store
from api.auth import Principal, require_admin

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/partner/v1", tags=["partner"])
admin_router = APIRouter(prefix="/api/admin/partner-keys", tags=["admin"])

PARTNER_DAILY_LIMIT = int(os.getenv("PARTNER_DAILY_LIMIT", "100"))

NOTES = ("description and evidence_quote are copied from the listed sources; why_relevant is an "
         "AI-written explanation. Every overview fact carries the source it was read from; a fact "
         "no source states is null. match is strong, good or possible (same field, fit unconfirmed).")


class SearchBody(BaseModel):
    query: str = Field(..., min_length=3, max_length=500, description="Research topic")
    limit: int = Field(PARTNER_LIMIT, ge=1, le=PARTNER_LIMIT)


def current_partner(request: Request) -> dict:
    key = request.scope.get("state", {}).get("partner")
    if not isinstance(key, dict):
        raise HTTPException(401, "Missing, invalid or revoked API key.")
    return key


@router.post("/startups/search")
def search_startups(body: SearchBody, partner: dict = Depends(current_partner)) -> dict:
    query = " ".join(body.query.split())
    llm = core.LLMClient(model=os.getenv("SCOUTING_LLM_MODEL", ""))
    key = hashlib.sha256(f"{query.casefold()}|{llm.provider}|{llm.model}".encode()).hexdigest()
    entry = store.cache_get_entry("partner_search", key)
    if entry is not None:
        # A cached answer costs nothing, so it is not charged to the quota.
        result, generated_at = entry
        store.partner_record(partner["id"], cached=True)
        used = store.partner_used_today(partner["id"])
    else:
        if not llm.available:
            raise HTTPException(503, "Research is temporarily unavailable.")
        used = store.partner_consume(partner["id"], partner["daily_limit"])
        if used is None:
            raise HTTPException(429, "Daily quota for this API key is used up.", headers={"Retry-After": "3600"})
        counting, calls = llm_mod.collect_usage()
        try:
            result = research_topic(query, llm)
        finally:
            llm_mod.stop_collecting_usage(counting)
            usage = llm_mod.summarize_usage(list(calls))
            store.partner_record(partner["id"], usage=usage)
        if not result["results"] and usage["calls"] and usage["failed_calls"] == usage["calls"]:
            # Every model call failed (provider down or credentials rejected): an outage, not an answer.
            store.partner_refund(partner["id"])
            log.warning("[partner] key %s: every model call failed, not charged", partner["id"])
            raise HTTPException(503, "Research is temporarily unavailable.")
        generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        # An empty answer may be a throttled web search; the next call should search again.
        if result["results"]:
            store.cache_put("partner_search", key, result)
        log.info("[partner] key %s: %d result(s), %d tokens", partner["id"], len(result["results"]),
                 usage["total_tokens"])
    results = result["results"][:body.limit]
    return {"query": query, "results": results, "count": len(results), "cached": entry is not None,
            "generated_at": generated_at, "notes": NOTES,
            "usage": {"used_today": used, "daily_limit": partner["daily_limit"]}}


class KeyBody(BaseModel):
    name: str = Field(..., min_length=2, max_length=80, description="Who the key is for")
    daily_limit: int = Field(PARTNER_DAILY_LIMIT, ge=1, le=10000)


@admin_router.get("")
def list_keys(user: Principal = Depends(require_admin)) -> dict:
    return {"keys": store.list_partner_keys()}


@admin_router.post("", status_code=201)
def create_key(body: KeyBody, user: Principal = Depends(require_admin)) -> dict:
    """The key is in this response and nowhere else: only its hash is stored."""
    raw, row = store.create_partner_key(body.name, user.upn, body.daily_limit)
    log.info("[partner] key %s created for %r by %s", row["id"], row["name"], user.upn)
    return {**row, "key": raw}


@admin_router.delete("/{key_id}")
def revoke_key(key_id: int, user: Principal = Depends(require_admin)) -> dict:
    if not store.revoke_partner_key(key_id):
        raise HTTPException(404, "No active key with that id.")
    log.info("[partner] key %s revoked by %s", key_id, user.upn)
    return {"revoked": key_id}
