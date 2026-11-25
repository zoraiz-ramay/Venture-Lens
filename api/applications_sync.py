"""Keeps every reviewer's applications workbook current on the deployed app.

At boot each worker folds the shared copy in S3 into its local workbook. A background thread then
runs core/applications_sync daily at GLASSDOLLAR_SYNC_HOUR_UTC: new applications are added, their
profiles fetched, the applications embeddings rebuilt for what changed, and the workbook, index and
state uploaded to S3 so the next container starts from them. While profiles are still queued after
a 429, the next run is set for when GlassDollar's window resets instead of the next day.

One run at a time across gunicorn workers (a Redis lease); the state file is shared on disk.
On by default only when APP_ENV=production; GLASSDOLLAR_SYNC=1/0 overrides.
"""
from __future__ import annotations

import json
import logging
import os
import secrets
import tempfile
import threading
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException

from api.auth import Principal, require_admin
from core import applications_sync as sync_mod
from core import s3
from core.config import DEFAULT_GLASSDOLLAR

log = logging.getLogger(__name__)

S3_XLSX_KEY = "data/glassdollar_applications.xlsx"
S3_STATE_KEY = "data/glassdollar_applications_sync.json"
S3_INDEX_PREFIX = "data/applications_index/"
SYNC_HOUR_UTC = int(os.getenv("GLASSDOLLAR_SYNC_HOUR_UTC", "5"))
RETRY_ON_ERROR = timedelta(hours=1)
# GlassDollar's window is about 15 minutes; used when a 429 does not say how long.
RETRY_ON_429 = timedelta(minutes=15)
# Profile lookups per run. The quota (~7 requests per window) is shared with reviewers' live
# lookups, so a run leaves some of it and the queue drains a few per window.
PROFILES_PER_RUN = int(os.getenv("GLASSDOLLAR_SYNC_PROFILES_PER_RUN", "4"))
_POLL_SECONDS = 300
_LEASE_KEY = "lease:applications_sync"
_LEASE_SECONDS = 3600

_local_lease = threading.Lock()
_wake = threading.Event()
_started = False

router = APIRouter(prefix="/api/admin/applications", tags=["admin"])


def enabled() -> bool:
    flag = os.getenv("GLASSDOLLAR_SYNC", "").strip()
    if flag:
        return flag == "1"
    return os.getenv("APP_ENV", "").strip().lower() == "production"


def _api_key() -> str:
    from core.config import GLASSDOLLAR_API_KEY
    return (GLASSDOLLAR_API_KEY or os.getenv("GLASSDOLLAR_API_KEY", "")).strip()


def _state_path() -> str:
    return os.path.join(os.path.dirname(os.path.abspath(DEFAULT_GLASSDOLLAR)), "glassdollar_applications_sync.json")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse(ts) -> datetime | None:
    try:
        return datetime.fromisoformat(str(ts)) if ts else None
    except ValueError:
        return None


def read_state() -> dict:
    try:
        with open(_state_path(), encoding="utf-8") as f:
            state = json.load(f)
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_state(state: dict) -> None:
    path = _state_path()
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1, default=str)
    os.replace(tmp, path)
    s3.upload_data_file(path, S3_STATE_KEY)


def next_daily(now: datetime) -> datetime:
    slot = now.replace(hour=SYNC_HOUR_UTC, minute=0, second=0, microsecond=0)
    return slot if slot > now else slot + timedelta(days=1)


class _Lease:
    """Held by one worker at a time; a crashed holder's lease expires after _LEASE_SECONDS."""

    def __init__(self):
        self.token = secrets.token_hex(8)
        self.held = False
        self._redis = None

    def __enter__(self):
        from api.flight import _redis
        self._redis = _redis()
        if self._redis is None:
            self.held = _local_lease.acquire(blocking=False)
        else:
            self.held = bool(self._redis.set(_LEASE_KEY, self.token, nx=True, ex=_LEASE_SECONDS))
        return self

    def __exit__(self, *exc):
        if not self.held:
            return False
        if self._redis is None:
            _local_lease.release()
        else:
            try:
                if self._redis.get(_LEASE_KEY) == self.token:
                    self._redis.delete(_LEASE_KEY)
            except Exception:
                log.warning("[applications_sync] could not release the lease; it expires on its own")
        return False


# ------------------------------------------------------------------------------- S3 and index

def _index_files():
    from core import catalogs, tool_search
    from core.llm import LLMClient
    catalog = catalogs.applications_catalog(DEFAULT_GLASSDOLLAR)
    model = LLMClient().embedding_model()
    return catalog, model, (tool_search._paths(catalog, model) if model else ())


def restore() -> None:
    """Fold the shared workbook, state and index from S3 into this container's copies."""
    fd, tmp = tempfile.mkstemp(suffix=".xlsx")
    os.close(fd)
    try:
        if s3.download_data_file(S3_XLSX_KEY, tmp) and sync_mod.merge_files(DEFAULT_GLASSDOLLAR, tmp):
            log.info("[applications_sync] workbook merged with the copy in S3")
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    state_tmp = _state_path() + ".s3"
    if s3.download_data_file(S3_STATE_KEY, state_tmp):
        os.replace(state_tmp, _state_path())
    catalog, model, paths = _index_files()
    if not paths or not catalog.get("available"):
        return
    vec_path, meta_path = paths
    downloaded = [p.with_name(p.name + ".s3") for p in paths]
    try:
        if all(s3.download_data_file(S3_INDEX_PREFIX + p.name, str(d)) for p, d in zip(paths, downloaded)):
            meta = json.loads(downloaded[1].read_text(encoding="utf-8"))
            # Only an index for exactly this workbook replaces the shipped one.
            if meta.get("checksum") == catalog.get("checksum"):
                os.replace(downloaded[0], vec_path)
                os.replace(downloaded[1], meta_path)
    finally:
        for d in downloaded:
            if d.exists():
                d.unlink()


def ensure_index() -> bool:
    """Rebuild the applications embeddings when they no longer match the workbook. True if rebuilt."""
    from core import tool_search
    from core.llm import LLMClient
    catalog, model, paths = _index_files()
    if not paths or not catalog.get("available"):
        return False
    if tool_search.load_index(catalog, model, tool_search._dims()) is not None:
        return False
    tool_search.build_index(catalog, LLMClient())
    for p in paths:
        s3.upload_data_file(str(p), S3_INDEX_PREFIX + p.name)
    return True


# ------------------------------------------------------------------------------------- the run

def run_once(force: bool = False) -> dict:
    """One sync, if this worker gets the lease and a run is due (or ``force``)."""
    with _Lease() as lease:
        if not lease.held:
            return {"status": "busy"}
        state = read_state()
        now = _now()
        due = _parse(state.get("next_run_at"))
        if not force and due and due > now:
            return {"status": "not_due", "next_run_at": due.isoformat()}
        state.update(last_run_at=now.isoformat(timespec="seconds"), running=True)
        _write_state(state)
        from core import glassdollar_api
        try:
            result = sync_mod.sync(glassdollar_api.get_client(), DEFAULT_GLASSDOLLAR,
                                   state.get("pending_profiles") or [], max_profiles=PROFILES_PER_RUN)
        except Exception as exc:
            log.exception("[applications_sync] sync failed")
            state.update(running=False, last_error=f"{type(exc).__name__}: {exc}"[:300],
                         next_run_at=(now + RETRY_ON_ERROR).isoformat(timespec="seconds"))
            _write_state(state)
            return {"status": "error", "error": state["last_error"]}
        if result["changed"]:
            s3.upload_data_file(DEFAULT_GLASSDOLLAR, S3_XLSX_KEY)
        try:
            result["index_rebuilt"] = ensure_index()
        except Exception as exc:
            log.warning("[applications_sync] applications index not rebuilt: %s", exc)
            result["index_rebuilt"] = False
            result["index_error"] = str(exc)[:300]
        unfinished = result["pending_profiles"] or not result["complete"]
        if not unfinished:
            next_run = next_daily(now)
        elif result["rate_limited"]:
            wait = timedelta(seconds=result["retry_after"] + 60) if result["retry_after"] is not None else RETRY_ON_429
            next_run = now + wait
        elif result["error"]:
            next_run = now + RETRY_ON_ERROR
        else:
            next_run = now + RETRY_ON_429
        pending = result.pop("pending_profiles")
        state.update(running=False, pending_profiles=pending, last_result=result,
                     last_error=result["error"], next_run_at=next_run.isoformat(timespec="seconds"))
        if not result["error"] and not result["rate_limited"]:
            state["last_success_at"] = now.isoformat(timespec="seconds")
        _write_state(state)
        log.info("[applications_sync] %d new applications, %d profiles filled, %d queued; next run %s",
                 result["new_applications"], result["profiles_filled"], len(pending), state["next_run_at"])
        return {"status": "done", **result, "pending_profiles": len(pending)}


def _loop() -> None:
    try:
        with _Lease() as lease:
            if lease.held:
                restore()
                ensure_index()
    except Exception:
        log.exception("[applications_sync] restore from S3 failed; using the local workbook")
    while True:
        try:
            run_once()
        except Exception:
            log.exception("[applications_sync] scheduled run failed")
        due = _parse(read_state().get("next_run_at"))
        wait = (due - _now()).total_seconds() if due else _POLL_SECONDS
        _wake.wait(timeout=min(_POLL_SECONDS, max(5.0, wait)))
        _wake.clear()


def start() -> None:
    """Start the daily refresh in this worker, once."""
    global _started
    if _started:
        return
    if not enabled():
        log.info("[applications_sync] off (set GLASSDOLLAR_SYNC=1 to enable)")
        return
    if not _api_key():
        log.warning("[applications_sync] off: GLASSDOLLAR_API_KEY is not set")
        return
    _started = True
    threading.Thread(target=_loop, name="applications-sync", daemon=True).start()


# ------------------------------------------------------------------------------------ admin API

@router.get("/sync")
def sync_status(user: Principal = Depends(require_admin)) -> dict:
    from core import catalogs
    catalog = catalogs.applications_catalog(DEFAULT_GLASSDOLLAR)
    state = read_state()
    return {"enabled": enabled(), "applications": len(catalog.get("entries", [])),
            **{k: state.get(k) for k in ("last_run_at", "last_success_at", "next_run_at", "last_result",
                                         "last_error", "running")},
            "pending_profiles": len(state.get("pending_profiles") or [])}


@router.post("/sync", status_code=202)
def sync_now(user: Principal = Depends(require_admin)) -> dict:
    if not _api_key():
        raise HTTPException(409, "GLASSDOLLAR_API_KEY is not set.")
    threading.Thread(target=run_once, kwargs={"force": True}, name="applications-sync-manual", daemon=True).start()
    return {"status": "started"}
