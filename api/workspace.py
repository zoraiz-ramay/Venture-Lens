"""Private runs (stored in SQLite, see store.private_put) and the Redis locks around them.

Private runs used to be Redis keys too. Redis in this container keeps nothing on disk, so every
redeploy erased every reviewer's Tracxn evaluations; the database is restored from S3 instead."""
import json
import hashlib
import secrets
import threading
from contextlib import contextmanager
from api.auth import sessions

_lock = threading.RLock()


@contextmanager
def locked(key, timeout=30, blocking_timeout=5):
    backend = sessions()
    lock = backend._client.lock("workspace-lock:" + key, timeout=timeout, blocking_timeout=blocking_timeout) if hasattr(backend, "_client") else _lock
    with lock:
        yield


def private_save(oid, name, result):
    from api import store
    run_id = -secrets.randbelow(2**52 - 1) - 1
    result = json.loads(json.dumps(result, default=str))
    result = {**result, "run_id": run_id, "private": True, "retention_days": store.PRIVATE_TTL_DAYS}
    # Filed under the department too: a private run for one department is not another's result.
    scope = "*" if result.get("departments") else (result.get("department") or {}).get("id", "")
    store.private_put(oid, run_id, result, aliases=[alias_key(oid, name, scope)])
    return result


def alias_key(oid, name, department_id=""):
    digest = hashlib.sha256(name.strip().casefold().encode()).hexdigest()
    return f"private-alias:{oid}:{digest}" + (f":{department_id}" if department_id else "")


def private_latest(oid, name, department_id="", assessment_key=None):
    from api import store
    run_id = store.private_alias(oid, alias_key(oid, name, department_id))
    run = private_get(oid, run_id) if run_id is not None else None
    stored = (run or {}).get("departments", {}).get("assessment_key") if department_id == "*" \
        else ((run or {}).get("assessment") or {}).get("assessment_key")
    if run and assessment_key and stored != assessment_key:
        return None
    return run


def private_get(oid, run_id):
    from api import store
    from core.assessment import hydrate
    run = store.private_fetch(oid, run_id)
    return hydrate(run) if run else run


def private_list(oid):
    from api import store
    from core.assessment import hydrate
    out = []
    for run_id, r in store.private_runs_for(oid):
        r = hydrate(r)
        if r:
            out.append({"id": run_id, "company": r["company"], "summary": r.get("summary", ""),
                "final_score": r.get("score", {}).get("final_score", 0), "pillar": r.get("routing", {}).get("pillar", ""),
                "created_at": r.get("run_created_at", ""), "private": True,
                "siemens_fit": r.get("score", {}).get("dimensions", {}).get("siemens_fit"),
                "department_assessments": r.get("department_assessments", {}),
                "hq": r.get("profile", {}).get("hq", ""), "dimensions": r.get("score", {}).get("dimensions", {}),
                "department_id": (r.get("department") or {}).get("id", ""),
                "department_label": (r.get("department") or {}).get("label", ""),
                "legacy": not r.get("department"),
                "total_status": (r.get("assessment") or {}).get("total_status", "")})
    return out


def private_assessment(oid, run_id, score, department_fit, routing=None):
    from api.store import merge_assessment
    with locked(f"private-assessment:{oid}:{run_id}"):
        result = private_get(oid, run_id)
        if result is None: return None
        result = merge_assessment(result, score, department_fit, routing)
        from api import store
        store.private_put(oid, run_id, result)
        return result
