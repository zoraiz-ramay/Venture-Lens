"""The reference databases the engine reads, browsable and searchable by any signed-in reviewer.

These are the same catalogs Siemens Fit and Solve a Problem match against (`core/catalogs.py`),
so a reviewer can look up the entry a score cited, or check what the catalog holds before trusting
a no-match. Each entry is served from the catalog's own record and nothing else: the applications
come through `applications_catalog`, which never copies an application's status, contact or
referral, so this route cannot leak them either.

Search is words, not meaning: every word of the query must appear in the entry. Embedding a query
would cost a model call per keystroke for a lookup a reviewer reads, not a ranking that decides.
"""
from __future__ import annotations

import os

from fastapi import APIRouter, HTTPException

from core import catalogs
from core.config import DEFAULT_GLASSDOLLAR, GLASSDOLLAR_API_KEY

router = APIRouter(prefix="/api/databases", tags=["databases"])

_APP_SOURCES = {catalogs.APPLICATION_SOURCE: "Application", catalogs.GLASSDOLLAR_PROFILE_SOURCE: "GlassDollar profile"}
_APP_LABELS = {"stage": "Stage", "business_model": "Business model", "partnership": "Partnership sought",
               "siemens_functions": "Siemens functions", "reference_customers": "Reference customers", "hq": "HQ",
               "founded": "Founded", "employees": "Employees", "funding": "Funding", "customers": "Customers"}
# Every application fact comes from one place, so its source is named once, under its column.
_APP_COLUMNS = [(k, _APP_LABELS[k], _APP_SOURCES[src]) for k, _, src in catalogs._APPLICATION_FACTS]


def _row(id_, title, text, url="", cells=None, more="", evaluate=""):
    """One table row: the entry's name and description, then its column values by key. ``more`` is
    longer text the row is searched by and shows on hover (an application's full pitch)."""
    return {"id": id_, "title": title, "text": text, "more": more, "url": url, "evaluate": evaluate,
            "cells": {k: v for k, v in (cells or {}).items() if v}}


def _application(e: dict) -> dict:
    return _row(e["name"], e["company"], e.get("short_description") or e.get("pitch", ""), e.get("website", ""),
                {k: f["value"] for k, f in e.get("facts", {}).items()}, more=e.get("pitch", ""), evaluate=e["company"])


def _tool(e: dict) -> dict:
    return _row(e["id"], e["name"], e.get("description", ""), e.get("url", ""),
                {"category": e.get("category", ""), "division": e.get("division", "")})


def _seller(e: dict) -> dict:
    return _row(e["id"], e["name"], e.get("description", ""), e.get("url", ""),
                {k: ", ".join(e.get(k, [])) for k in ("industries", "topics", "regions", "motion")})


def _need(e: dict) -> dict:
    return _row(e["id"], e.get("capability") or e["id"], e.get("description", ""), "",
                {"department": e.get("department", ""), "category": e.get("category", ""),
                 "keywords": ", ".join(e.get("keywords", []))})


# id → (label, what it is and what reads it, loader, row shape, columns after name and description).
# Ordered as the tabs are.
DATABASES = {
    "applications": ("Startup applications", "Startups that applied to Siemens through GlassDollar: their pitch-form "
                     "answers and the profile GlassDollar filled in. Solve a Problem searches these first.",
                     lambda: catalogs.applications_catalog(DEFAULT_GLASSDOLLAR), _application, _APP_COLUMNS),
    "tools": ("Siemens tools", "Siemens products and software. Empower recommends tools from this catalog.",
              catalogs.tools_catalog, _tool, [("category", "Category", ""), ("division", "Division", "")]),
    "xcelerator": ("Xcelerator sellers", "Partners selling on the Siemens Xcelerator marketplace. Connect counts how "
                   "many of them already sell what a startup sells.", catalogs.xcelerator_catalog, _seller,
                   [("industries", "Industries", ""), ("topics", "Topics", ""), ("regions", "Regions", ""),
                    ("motion", "Motion", "")]),
    "needs": ("Department needs", "The capabilities each Siemens department says it needs. Collaborate matches a "
              "startup against its department's needs.", catalogs.needs_index_catalog, _need,
              [("department", "Department", ""), ("category", "Category", ""), ("keywords", "Keywords", "")]),
}


def _source(cat: dict, key: str) -> str:
    if key == "needs":
        from core.department_needs import _XLSX_PATH
        return os.path.basename(_XLSX_PATH)
    if key == "applications":
        return os.path.basename(DEFAULT_GLASSDOLLAR)
    return cat.get("path", "")


def _haystack(entry: dict) -> str:
    return " ".join([entry["title"], entry["text"], entry["more"], *entry["cells"].values()]).casefold()


def search(entries: list[dict], q: str) -> list[dict]:
    """Every entry holding every word of ``q``; title matches first, the catalog's order otherwise."""
    words = q.casefold().split()
    if not words:
        return entries
    hits = [e for e in entries if all(w in _haystack(e) for w in words)]
    phrase = " ".join(words)

    def rank(e):
        title = e["title"].casefold()
        return 0 if title.startswith(phrase) else 1 if phrase in title else 2
    return sorted(hits, key=rank)


@router.get("")
def list_databases() -> dict:
    out = []
    for key, (label, about, load, *_) in DATABASES.items():
        cat = load()
        out.append({"id": key, "label": label, "description": about, "source": _source(cat, key),
                    "available": bool(cat.get("available")), "reason": cat.get("reason", ""),
                    "count": len(cat.get("entries", []))})
    # Searched live during an evaluation, never copied here, so there is nothing to browse.
    live = [{"id": "glassdollar", "label": "GlassDollar", "available": bool(GLASSDOLLAR_API_KEY or os.getenv("GLASSDOLLAR_API_KEY")),
             "description": "The live startup database, searched first when a startup is evaluated."},
            {"id": "tracxn", "label": "Tracxn", "available": bool(os.getenv("TRACXN_REDIRECT_URI", "").strip()),
             "description": "Searched with your own Tracxn account once you connect it, from Solve a Problem or the assistant."}]
    return {"databases": out, "live": live}


@router.get("/{key}")
def browse(key: str, q: str = "", offset: int = 0, limit: int = 50) -> dict:
    if key not in DATABASES:
        raise HTTPException(status_code=404, detail=f"No database named {key}.")
    label, about, load, shape, columns = DATABASES[key]
    cat = load()
    head = {"id": key, "label": label, "description": about, "source": _source(cat, key),
            "columns": [{"key": k, "label": lab, "source": src} for k, lab, src in columns]}
    if not cat.get("available"):
        return {**head, "available": False, "reason": cat.get("reason", ""), "total": 0, "entries": []}
    offset, limit = max(0, offset), max(1, min(limit, 100))
    hits = search([shape(e) for e in cat["entries"]], q[:200])
    return {**head, "available": True, "reason": "", "total": len(hits), "offset": offset,
            "entries": hits[offset:offset + limit]}
