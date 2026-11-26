"""Daily refresh of the applications workbook (data/glassdollar_applications.xlsx) from GlassDollar.

Only NEW applications are fetched: the API lists a challenge's applications newest first, so paging
stops at the first page holding one the workbook already has. Each new company's profile costs one
request against the same small quota, so profiles are queued and fetched until GlassDollar answers
429; the caller (api/applications_sync.py) runs again once the window resets.

An application removed on GlassDollar's side stays in the workbook: fetching only new ones never
sees a removal.

The workbook keeps the export's one-sheet layout (the columns of COLUMNS), one row per application.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from typing import Any

from .glassdollar_api import GlassDollarError, GlassDollarRateLimited

log = logging.getLogger(__name__)

CHALLENGE_ID = int(os.getenv("GLASSDOLLAR_CHALLENGE_ID", "202"))
PAGE_SIZE = 100
MAX_PAGES = 20

FORM_FIELDS = {
    "Your pitch": "your_pitch",
    "Differentiation": "differentiation",
    "Development stage of your solution": "development_stage",
    "Business model": "business_model",
    "Reference customers": "reference_customers",
    "Which Siemens function will profit from your solution?": "siemens_functions",
    "What type of partnership are you seeking for?": "partnership_type",
    "Referral": "referral",
}
MULTISELECT_FIELDS = {
    "Development stage of your solution": "Stage",
    "What type of partnership are you seeking for?": "Partnership",
    "Which Siemens function will profit from your solution?": "Function",
}
MULTISELECT_OPTIONS = {
    "Stage": [
        "Early market stage (you are selling an early version of your solution, early adopters are your main clients)",
        "Growth market stage (your solution is mature, and you are selling it to your main target market)",
        "Idea stage (The IP or/and idea of the solution does exist, but no functional prototype)",
        "Prototype stage (a working prototype of your solution does exist)",
    ],
    "Partnership": [
        "Collaborate: Venture Clienting",
        "Connect: Ecosystem Partner",
        "Empower: Software",
    ],
    "Function": [
        "Communication", "Finance", "HR", "IT", "Legal", "Logistics / Supply Chain",
        "Marketing / Sales / Retail", "Production / Manufacturing", "Purchasing / Procurement",
        "Research & Development of Products, Services, etc.",
    ],
}
PROFILE_COLUMNS = [
    "company_name", "website", "domain", "hq", "founded_year", "employee_band",
    "employees_count", "funding", "short_description", "about_enriched", "linkedin_url",
    "crunchbase_url", "customers",
]
COLUMNS = [
    "startup_id", "pitch_id", "submission_title", "status", "contact_name", "contact_email",
    "challenge", "archived_at", *FORM_FIELDS, "Upload your Pitch Deck", "has_pdf",
    "pdf_filename", "pdf_local_path", "pdf_fileid", "has_profile", *PROFILE_COLUMNS,
    *[f"{prefix}: {option}" for prefix, options in MULTISELECT_OPTIONS.items() for option in options],
]
# API company field -> workbook column, for the fields copied as they are.
_PROFILE_FIELDS = {
    "company_name": "name", "website": "website", "domain": "domain",
    "short_description": "short_description", "hq": "hq", "founded_year": "founded_year",
    "funding": "funding", "about_enriched": "long_description",
    "linkedin_url": "linkedin_url", "crunchbase_url": "crunchbase_url",
}
# Excel's cell limit; longer text is cut rather than failing the whole write.
_EXCEL_MAX = 32767


def _blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def norm_id(value) -> str:
    if value is None or isinstance(value, bool):
        return ""
    try:
        return str(int(float(value)))
    except (TypeError, ValueError):
        return str(value).strip()


def display_value(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, list):
        return " | ".join(str(display_value(item)) for item in value if item is not None)
    if isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False)
    return value


def _submission(application: dict) -> dict:
    raw = application.get("submission_json")
    if isinstance(raw, str) and raw.strip():
        try:
            raw = json.loads(raw)
        except ValueError:
            log.warning("[applications_sync] application %s has unreadable submission_json", application.get("id"))
            return {}
    return raw if isinstance(raw, dict) else {}


def _attachments(application: dict, submission: dict) -> list[dict]:
    """File answers and documents, once each by file ID."""
    out, seen = [], set()
    candidates = list(application.get("documents") or [])
    for answer in submission.values():
        if isinstance(answer, list):
            candidates.extend(item for item in answer if isinstance(item, dict))
    for doc in candidates:
        if not isinstance(doc, dict) or not any(k in doc for k in ("fileId", "attachment_url", "document_type")):
            continue
        key = str(doc.get("fileId") or doc.get("attachment_url") or doc)
        if key not in seen:
            seen.add(key)
            out.append(doc)
    return out


def _canon(text) -> str:
    return " ".join(str(text).split()).casefold()


def application_row(application: dict, challenge_title: str = "") -> dict:
    """One API application as a workbook row, in the columns of COLUMNS."""
    startup = application.get("company") or application.get("startup") or {}
    if not isinstance(startup, dict):
        startup = {}
    submission = _submission(application)
    attachments = _attachments(application, submission)
    pdfs = [d for d in attachments if str(d.get("name") or "").casefold().endswith(".pdf")
            or str(d.get("document_type") or "").casefold() in ("pdf", "application/pdf")]
    row = {column: None for column in COLUMNS}
    row.update({
        "startup_id": startup.get("id"),
        "pitch_id": application.get("id"),
        "submission_title": application.get("title"),
        "status": application.get("status"),
        "contact_name": application.get("contact_name"),
        "contact_email": application.get("contact_email"),
        "challenge": challenge_title or None,
        "archived_at": application.get("archived_at"),
        "Upload your Pitch Deck": display_value([d.get("name") for d in attachments]) or None,
        "has_pdf": int(bool(pdfs)),
        "pdf_filename": display_value([d.get("name") for d in pdfs]) or None,
        "pdf_fileid": display_value([d.get("fileId") for d in pdfs]) or None,
        "has_profile": int(bool(startup)),
        "company_name": startup.get("name") or application.get("title"),
        "domain": startup.get("domain"),
        "website": startup.get("website") or application.get("website_url"),
        "short_description": startup.get("short_description") or application.get("elevator_pitch") or None,
    })
    fallbacks = {
        "your_pitch": application.get("elevator_pitch"),
        "differentiation": application.get("differentiation"),
        "reference_customers": application.get("customer_references"),
        "business_model": application.get("enterprise_pricing_model"),
    }
    for label, key in FORM_FIELDS.items():
        value = display_value(submission.get(key, fallbacks.get(key)))
        row[label] = None if _blank(value) else value
    for label, prefix in MULTISELECT_FIELDS.items():
        selected = submission.get(FORM_FIELDS[label]) or []
        chosen = {_canon(v) for v in (selected if isinstance(selected, list) else [selected])}
        for option in MULTISELECT_OPTIONS[prefix]:
            row[f"{prefix}: {option}"] = int(_canon(option) in chosen)
    return row


def apply_profile(row: dict, company: dict) -> None:
    """Fill a row from a full API company profile; a non-empty API value wins."""
    for column, field in _PROFILE_FIELDS.items():
        value = company.get(field)
        if not _blank(value):
            row[column] = display_value(value)
    employees = company.get("employee_count")
    if isinstance(employees, int) or (isinstance(employees, str) and employees.strip().isdigit()):
        row["employees_count"] = int(employees)
    elif not _blank(employees):
        row["employee_band"] = str(employees)
    customers = company.get("referenced_customers") or []
    if isinstance(customers, list) and customers:
        row["customers"] = display_value([c.get("name") or c if isinstance(c, dict) else c for c in customers])
    row["has_profile"] = 1


# ------------------------------------------------------------------------------------ workbook

def read_workbook(path: str) -> tuple[str, list[str], list[dict]]:
    """(sheet title, headers, rows) of the workbook's first sheet."""
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb.worksheets[0]
        it = ws.iter_rows(values_only=True)
        headers = [str(h).strip() if h is not None else "" for h in next(it, ())]
        rows = [dict(zip(headers, values)) for values in it if any(v is not None for v in values)]
        return ws.title, headers, rows
    finally:
        wb.close()


def write_workbook(path: str, title: str, headers: list[str], rows: list[dict]) -> None:
    """Replace the workbook in one step, so a reader never sees half a file."""
    from openpyxl import Workbook
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    wb = Workbook()
    ws = wb.active
    ws.title = title or "applications"
    for r, values in enumerate([headers, *([row.get(h) for h in headers] for row in rows)], start=1):
        for c, v in enumerate(values, start=1):
            v = display_value(v)
            if isinstance(v, str):
                cell = ws.cell(r, c, ILLEGAL_CHARACTERS_RE.sub("", v)[:_EXCEL_MAX])
                # Text a startup typed stays text, even when it starts with "=".
                cell.data_type = "s"
            else:
                ws.cell(r, c, v)
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix=".applications-", suffix=".xlsx", dir=directory)
    os.close(fd)
    try:
        wb.save(tmp)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def _pitch_sort_key(row: dict):
    pid = norm_id(row.get("pitch_id"))
    return (0, -int(pid)) if pid.isdigit() else (1, 0)


def merge_rows(primary: list[dict], other: list[dict]) -> list[dict]:
    """Union by pitch_id, newest first. A row in both keeps primary's values and takes other's
    only where primary is blank, so neither copy can erase what the other learned."""
    by_id: dict[str, dict] = {}
    loose: list[dict] = []
    for source in (primary, other):
        for row in source:
            pid = norm_id(row.get("pitch_id"))
            if not pid:
                loose.append(dict(row))
            elif pid not in by_id:
                by_id[pid] = dict(row)
            else:
                kept = by_id[pid]
                for k, v in row.items():
                    if _blank(kept.get(k)) and not _blank(v):
                        kept[k] = v
    return sorted(by_id.values(), key=_pitch_sort_key) + loose


def merge_files(path: str, other_path: str) -> bool:
    """Fold ``other_path``'s rows into ``path``. True when ``path`` changed."""
    if not os.path.exists(path):
        os.replace(other_path, path)
        return True
    title, headers, rows = read_workbook(path)
    _, other_headers, other_rows = read_workbook(other_path)
    merged = merge_rows(rows, other_rows)
    all_headers = headers + [h for h in other_headers if h and h not in headers]
    if merged == rows and all_headers == headers:
        return False
    write_workbook(path, title, all_headers, merged)
    return True


# ---------------------------------------------------------------------------------------- sync

def _has_profile_data(row: dict) -> bool:
    return any(not _blank(row.get(c)) for c in ("hq", "founded_year", "employees_count", "employee_band",
                                                  "funding", "about_enriched", "customers"))


def sync(client, path: str, pending: list[str] | None = None, challenge_id: int = CHALLENGE_ID,
         max_profiles: int | None = None) -> dict:
    """Add new applications to the workbook at ``path`` and fill queued company profiles.

    ``pending`` is the queue left by the previous run; at most ``max_profiles`` of it is looked up.
    Returns what happened, including the remaining queue and, when GlassDollar answered 429, how
    many seconds until it resets. Errors other than a 429 propagate when nothing has been fetched yet.
    """
    title, headers, rows = read_workbook(path)
    headers = headers + [c for c in COLUMNS if c not in headers]
    known = {norm_id(r.get("pitch_id")) for r in rows} - {""}
    challenge_title = next((str(r["challenge"]) for r in rows if not _blank(r.get("challenge"))), "")
    result = {"new_applications": 0, "profiles_filled": 0, "profiles_not_found": 0,
              "rate_limited": False, "retry_after": None, "complete": True, "error": ""}

    new_apps: list[dict] = []
    try:
        for page in range(MAX_PAGES):
            apps = client.list_challenge_applications(challenge_id, limit=PAGE_SIZE, offset=page * PAGE_SIZE)
            fresh = [a for a in apps if isinstance(a, dict) and norm_id(a.get("id")) not in known]
            new_apps.extend(fresh)
            if len(apps) < PAGE_SIZE or len(fresh) < len(apps):
                break
        else:
            result["complete"] = False
    except GlassDollarRateLimited as exc:
        # A partial list would leave a gap the next run never revisits, so nothing is added.
        result.update(rate_limited=True, retry_after=exc.retry_after, complete=False, error=str(exc)[:300])
        return {**result, "pending_profiles": list(pending or [])}

    seen_ids: set[str] = set()
    new_rows = []
    for app in new_apps:
        pid = norm_id(app.get("id"))
        if pid and pid not in seen_ids:
            seen_ids.add(pid)
            new_rows.append(application_row(app, challenge_title))

    profiled = {}
    for r in rows:
        sid = norm_id(r.get("startup_id"))
        if sid and _has_profile_data(r):
            profiled.setdefault(sid, r)
    queue = list(dict.fromkeys(str(p) for p in (pending or []) if str(p)))
    for row in new_rows:
        sid = norm_id(row.get("startup_id"))
        if not sid:
            continue
        if sid in profiled:
            for c in PROFILE_COLUMNS:
                if _blank(row.get(c)) and not _blank(profiled[sid].get(c)):
                    row[c] = profiled[sid][c]
        elif sid not in queue:
            queue.append(sid)
    rows = new_rows + rows
    result["new_applications"] = len(new_rows)

    remaining = list(queue)
    for sid in queue[:max_profiles] if max_profiles is not None else queue:
        try:
            company = client.get_company(int(sid))
        except GlassDollarRateLimited as exc:
            result.update(rate_limited=True, retry_after=exc.retry_after)
            break
        except GlassDollarError as exc:
            if exc.status_code == 404:
                company = None
            else:
                result["error"] = str(exc)[:300]
                break
        except (TypeError, ValueError):
            company = None
        remaining.remove(sid)
        if not company:
            result["profiles_not_found"] += 1
            continue
        for row in rows:
            if norm_id(row.get("startup_id")) == sid:
                apply_profile(row, company)
        result["profiles_filled"] += 1

    if result["new_applications"] or result["profiles_filled"]:
        write_workbook(path, title, headers, rows)
    result["pending_profiles"] = remaining
    result["changed"] = bool(result["new_applications"] or result["profiles_filled"])
    return result
