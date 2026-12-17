"""SQLite persistence for evaluation runs with S3 backup.

Stored per run: summary columns for fast listing + the full result JSON blob.
DB lives at DATA_DIR/runs.db (override with RUNS_DB).

On first connection the DB is restored from S3 if a remote copy exists and no
local file is present; a restore that fails for any reason but "no copy yet" turns uploads off
for the container, so an empty database never replaces the stored one. After every write (save_run, delete_run, add_override)
the DB is uploaded back to S3 (debounced, see _upload_to_s3) so it survives container
restarts and redeployments.
"""
from __future__ import annotations

import atexit
import hashlib
import json
import logging
import os
import pathlib
import secrets
import shutil
import sqlite3
import threading
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone

from core.config import BASE_DIR
# Every stored run is read through this, so a traction-rubric change reaches old runs without a
# migration, the weighted total always agrees with its components, and the Explore grid cannot
# disagree with the profile it links to.
from core.assessment import hydrate

log = logging.getLogger(__name__)

DB_PATH = os.getenv("RUNS_DB", str(pathlib.Path(BASE_DIR) / "runs.db"))

# ----------------------------------------------------------------- S3 sync
_S3_DB_KEY = "data/runs.db"
_s3_lock = threading.Lock()
_restored = False


_BACKUP_PREFIX = "data/backups/"
# A redeploy overlaps two containers: the new one restores data/runs.db while the old one is still
# serving and, at shutdown, flushes its pending upload. Without a fence that last upload replaces
# the new container's copy, and every run saved since the new container started is gone. So each
# container claims data/runs.db by writing its token here; one that finds a newer token is
# "superseded" and saves under _CONFLICT_PREFIX instead, where nothing it writes can overwrite.
_S3_OWNER_KEY = "data/runs.db.owner"
_CONFLICT_PREFIX = "data/conflicts/"
# What this process knows about the S3 copy, for /api/status. "blocked" means the restore failed for
# a reason other than "there is no copy yet": the local database may be empty, and uploading it
# would replace every stored run in S3 with nothing, so this process does not upload at all.
sync_state = {"restore": "pending", "blocked": False, "superseded": False,
              "last_upload": "", "last_error": ""}
_backed_up_on = ""


def _s3_client():
    from core import s3
    return s3._client()


def _s3_available() -> bool:
    from core import s3
    return s3._available()


def _s3_bucket() -> str:
    from core import s3
    return s3.S3_BUCKET


def _missing(exc: Exception) -> bool:
    """Whether a download failed because the object does not exist — the only failure that means
    "start fresh". Anything else (throttling, a network blip, a role not yet attached) is not."""
    code = str(getattr(exc, "response", {}).get("Error", {}).get("Code", ""))
    return code in ("404", "NoSuchKey", "NotFound")


def _restore_from_s3() -> None:
    """Download runs.db from S3 if no local copy exists yet.

    A redeployed container starts without runs.db, so this is what carries every stored run across
    a deploy. Gunicorn runs two workers, each importing this module; a file lock makes the second
    wait for the first's download instead of racing it into the same path."""
    global _restored
    if _restored:
        return
    with _s3_lock:
        if _restored:
            return
        if not _s3_available():
            sync_state["restore"] = "off"
            _restored = True
            return
        os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
        import fcntl
        with open(DB_PATH + ".restore.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                _restore_locked()
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)
        _restored = True


def _restore_locked() -> None:
    import time
    failed_marker = DB_PATH + ".restore-failed"
    if os.path.exists(failed_marker):
        # The other worker's restore failed and then created an empty schema file at DB_PATH: that
        # file is not the stored database, and this worker must not upload it either.
        sync_state.update(restore="failed", blocked=True)
        return
    if os.path.exists(DB_PATH):
        sync_state["restore"] = "local"
        log.info("[store] Local DB already exists at %s, skipping S3 restore", DB_PATH)
        return
    # Claimed before the download, not after: an upload the old container makes in between then
    # goes to conflicts/ rather than into a copy this container has already read past.
    _claim_ownership()
    tmp = f"{DB_PATH}.s3tmp.{os.getpid()}"
    for attempt in range(4):
        try:
            _s3_client().download_file(_s3_bucket(), _S3_DB_KEY, tmp)
            shutil.move(tmp, DB_PATH)
            sync_state["restore"] = "restored"
            log.info("[store] Restored DB from s3://%s/%s -> %s", _s3_bucket(), _S3_DB_KEY, DB_PATH)
            return
        except Exception as exc:
            if os.path.exists(tmp):
                os.remove(tmp)
            if _missing(exc):
                sync_state["restore"] = "fresh"
                log.info("[store] No DB in S3 yet, starting fresh: %s", exc)
                return
            sync_state["last_error"] = str(exc)[:300]
            if attempt < 3:
                time.sleep(2 ** attempt)
    sync_state.update(restore="failed", blocked=True)
    open(failed_marker, "w").close()
    log.error("[store] Could not restore DB from s3://%s/%s; uploads are OFF for this process so an "
              "empty database cannot overwrite the stored one: %s", _s3_bucket(), _S3_DB_KEY,
              sync_state["last_error"])


def _owner_path() -> str:
    return DB_PATH + ".owner"


def _claim_ownership() -> None:
    """Make this container the one whose uploads go to data/runs.db.

    The token is kept beside the database so the second gunicorn worker, which finds runs.db
    already restored, uses the same one. A failed claim is only logged: it leaves the previous
    owner's token in place, so this container's first upload sees it is "superseded" and saves to
    conflicts/ — the safe direction."""
    import secrets
    import socket
    token = f"{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{socket.gethostname()}-{secrets.token_hex(4)}"
    with open(_owner_path(), "w") as f:
        f.write(token)
    try:
        _s3_client().upload_file(_owner_path(), _s3_bucket(), _S3_OWNER_KEY)
    except Exception as exc:
        sync_state["last_error"] = str(exc)[:300]
        log.warning("[store] Could not claim s3://%s/%s: %s", _s3_bucket(), _S3_OWNER_KEY, exc)


def _my_token() -> str:
    try:
        with open(_owner_path()) as f:
            return f.read().strip()
    except OSError:
        return ""


def _current_owner(client) -> str | None:
    """The token in S3, "" when there is none yet (a bucket written before the fence existed).
    Any other failure raises: an owner that cannot be read is not an owner that is absent."""
    tmp = f"{DB_PATH}.owner.s3tmp.{os.getpid()}.{threading.get_ident()}"
    try:
        client.download_file(_s3_bucket(), _S3_OWNER_KEY, tmp)
        with open(tmp) as f:
            return f.read().strip()
    except Exception as exc:
        if _missing(exc):
            return ""
        raise
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


# Writes within this many seconds share one upload. Every write used to start its own thread
# uploading the whole file, so a single evaluation (run row, children, search, aliases, cache)
# shipped the database to S3 several times over.
S3_UPLOAD_DELAY = float(os.getenv("S3_UPLOAD_DELAY", "5"))
_upload_state = threading.Lock()
_upload_scheduled = False


def _upload_to_s3() -> None:
    """Schedule an upload of runs.db to S3; writes in the next S3_UPLOAD_DELAY seconds join it."""
    global _upload_scheduled
    if sync_state["blocked"] or not _s3_available():
        return
    with _upload_state:
        if _upload_scheduled:
            return
        _upload_scheduled = True
    timer = threading.Timer(S3_UPLOAD_DELAY, _upload_now)
    timer.daemon = True
    timer.start()


def _snapshot(dest: str) -> None:
    """A consistent copy of the database, including what is still only in the WAL.

    The database runs in WAL mode (_cache_conn sets it, and the mode is a property of the file),
    so a commit sits in runs.db-wal until a checkpoint folds it into runs.db. Uploading runs.db
    itself therefore shipped a copy that could lack the newest runs, and a container restored from
    it would come back without them. The backup API reads through the WAL.
    """
    src = sqlite3.connect(DB_PATH, timeout=30)
    try:
        out = sqlite3.connect(dest)
        try:
            src.backup(out)
        finally:
            out.close()
    finally:
        src.close()


def _upload_now() -> None:
    global _upload_scheduled
    with _upload_state:
        # Cleared before the snapshot, not after: a write landing during the upload schedules
        # another one rather than being silently left out of S3.
        _upload_scheduled = False
    with _s3_lock:
        tmp = DB_PATH + ".upload"
        try:
            if sync_state["blocked"]:
                return
            _snapshot(tmp)
            client = _s3_client()
            mine = _my_token()
            if not sync_state["superseded"]:
                owner = _current_owner(client)
                if owner and owner != mine:
                    sync_state["superseded"] = True
                    log.error("[store] A newer container owns s3://%s/%s; this one now saves to %s "
                              "only", _s3_bucket(), _S3_DB_KEY, _CONFLICT_PREFIX)
            if sync_state["superseded"]:
                # One key per container, overwritten by its own later uploads: its final state is
                # kept for a manual merge, and data/runs.db is never touched.
                key = f"{_CONFLICT_PREFIX}runs-{mine or os.getpid()}.db"
                client.upload_file(tmp, _s3_bucket(), key)
                log.warning("[store] Saved superseded DB to s3://%s/%s", _s3_bucket(), key)
                return
            client.upload_file(tmp, _s3_bucket(), _S3_DB_KEY)
            sync_state["last_upload"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            log.debug("[store] Synced DB to s3://%s/%s", _s3_bucket(), _S3_DB_KEY)
            _daily_backup(client, tmp)
        except Exception as exc:
            sync_state["last_error"] = str(exc)[:300]
            log.warning("[store] S3 upload failed: %s", exc)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass


def _daily_backup(client, snapshot: str) -> None:
    """The first upload each day is also kept under its date. data/runs.db is overwritten on every
    write, so a bad copy reaching it would otherwise take every earlier run with it."""
    global _backed_up_on
    today = datetime.now(timezone.utc).date().isoformat()
    if _backed_up_on == today:
        return
    client.upload_file(snapshot, _s3_bucket(), f"{_BACKUP_PREFIX}runs-{today}.db")
    _backed_up_on = today


def _flush_pending_upload() -> None:
    """At shutdown, upload a scheduled write now instead of losing it with the timer thread."""
    if _upload_scheduled:
        _upload_now()


atexit.register(_flush_pending_upload)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company     TEXT NOT NULL,
    pillar      TEXT,
    secondary   TEXT,
    final_score REAL,
    sfs         INTEGER DEFAULT 0,
    engine      TEXT,
    created_at  TEXT NOT NULL,
    result_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS overrides (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id        INTEGER NOT NULL,
    prev_pillar   TEXT,
    new_pillar    TEXT NOT NULL,
    reason        TEXT NOT NULL,
    evidence_note TEXT,
    reviewer      TEXT,
    created_at    TEXT NOT NULL
);

-- ---------------- normalized entities: everything fetched from APIs/searches ----------------
CREATE TABLE IF NOT EXISTS companies (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
    website        TEXT, domain TEXT, hq TEXT, founded_year TEXT,
    parent_group   TEXT, employees TEXT, funding TEXT, stage TEXT,
    latest_run_id  INTEGER,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS people (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    kind       TEXT NOT NULL,           -- founder | advisor | key_team
    name       TEXT NOT NULL,
    role       TEXT, background TEXT, affiliation TEXT,
    linkedin   TEXT, source_url TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS programs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name       TEXT NOT NULL,
    type       TEXT,                    -- incubator | accelerator | corporate_program
    source_url TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reference_customers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name       TEXT NOT NULL,
    status     TEXT,                    -- verified | partial | unverified | contradicted | ''
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_facts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES runs(id),
    company_id  INTEGER REFERENCES companies(id),
    key         TEXT, value TEXT, source_url TEXT,
    method      TEXT, source_type TEXT,
    confidence  REAL, verified INTEGER, retrieved_at TEXT
);
CREATE TABLE IF NOT EXISTS tool_matches (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id     INTEGER NOT NULL REFERENCES runs(id),
    company_id INTEGER REFERENCES companies(id),
    tool       TEXT NOT NULL,
    division   TEXT, relation TEXT, confidence REAL, rationale TEXT
);
CREATE TABLE IF NOT EXISTS web_cache (
    key        TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    payload    TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- ---------------- per-reviewer workspace (keyed on the Entra oid) ----------------
-- One row per /api/evaluate call, whether or not it re-ran the pipeline. This is BOTH the
-- reviewer's own list of startups and the admin activity log, which is why it records
-- served_from: the difference between the two is the whole point of the shared cache.
CREATE TABLE IF NOT EXISTS searches (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_oid     TEXT NOT NULL,
    user_upn     TEXT,
    query        TEXT NOT NULL,           -- what the reviewer typed, before resolution
    company_id   INTEGER,                 -- nullable: delete_run does not cascade
    company_name TEXT,                    -- resolved name, denormalized so the list survives deletes
    run_id       INTEGER,                 -- nullable for the same reason
    served_from  TEXT,                    -- cache | fresh | research (another department's research reused) | shared (attached to another reviewer's in-flight run)
    created_at   TEXT NOT NULL,
    duration_ms  INTEGER                  -- how long the reviewer waited; NULL on rows logged before it was timed
);
-- Sign-ins are recorded here rather than counted from Redis: sessions there expire after
-- SESSION_TTL (8h by default), so Redis can answer "who is online" but never "how many
-- sessions this month", which is what the admin dashboard asks.
CREATE TABLE IF NOT EXISTS sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_oid   TEXT NOT NULL,
    user_upn   TEXT,
    started_at TEXT NOT NULL
);
-- Every string that has ever been used to reach a company: the name a reviewer typed, the
-- name the pipeline resolved it to, and its domain. Without this the cache-first lookup in
-- /api/evaluate misses its own writes -- it searches on the typed name while save_run stores
-- the RESOLVED one, so "phena" never finds the run filed under "Phena Technologies" and the
-- whole external pipeline runs again for a company already in the database.
CREATE TABLE IF NOT EXISTS company_aliases (
    alias      TEXT PRIMARY KEY COLLATE NOCASE,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_threads (
    user_oid      TEXT NOT NULL,
    thread_key    TEXT NOT NULL,
    messages_json TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (user_oid, thread_key)
);
-- A reviewer's own figure for one of a profile's key metrics, set through Zorro when they ask
-- (/api/ask, persona "zorro"). Theirs alone, like saved_views: never shown to anyone else, never
-- written into a run and never read by scoring. Kept with the kind of figure it is (a Zorro label
-- or "Your figure"), what it rests on and the page that supports it, if any.
-- A reviewer's own changes to Team & ecosystem, made through Zorro on request: a name added to,
-- or removed from, one of its lists, or a note on one. Theirs alone, like my_fields — never written
-- into a run, never shown to anyone else, never read by scoring.
CREATE TABLE IF NOT EXISTS my_team (
    user_oid    TEXT NOT NULL,
    company_key TEXT NOT NULL,
    list        TEXT NOT NULL,             -- investors | programmes | partners | customers
    name        TEXT NOT NULL,
    op          TEXT NOT NULL,             -- add | remove | note
    note        TEXT NOT NULL DEFAULT '',
    source_url  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (user_oid, company_key, list, name)
);
CREATE TABLE IF NOT EXISTS my_fields (
    user_oid    TEXT NOT NULL,
    company_key TEXT NOT NULL,             -- the company name, casefolded, as chat_threads
    field       TEXT NOT NULL,
    value       TEXT NOT NULL,
    label       TEXT NOT NULL,
    basis       TEXT NOT NULL DEFAULT '',
    source_url  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (user_oid, company_key, field)
);
-- Zorro's canvas: the tables and charts a reviewer asked him for on a company's profile. Theirs
-- alone, like my_fields; a spec, not an image, so the page draws it in its own theme.
CREATE TABLE IF NOT EXISTS my_canvas (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_oid    TEXT NOT NULL,
    company_key TEXT NOT NULL,
    spec_json   TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_views (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_oid     TEXT NOT NULL,
    name         TEXT NOT NULL COLLATE NOCASE,
    columns_json TEXT NOT NULL,
    filters_json TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    UNIQUE (user_oid, name)
);
-- Admins granted from inside the app. This is the SECOND source of admin rights, never the
-- only one: ADMIN_UPNS stays the seed (see is_admin in api/auth.py), because a system with no
-- "not configured, so allow" branch anywhere would otherwise have no way to make its first
-- grant once this table is empty. Keyed on UPN rather than oid because you grant access to a
-- colleague by typing their sign-in name, before they have ever signed in and been given one.
CREATE TABLE IF NOT EXISTS admins (
    upn        TEXT PRIMARY KEY COLLATE NOCASE,
    granted_by TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT ''
);
-- ---------------- research produced after an evaluation, kept so it is served, not re-searched ----------------
-- Every on-demand lookup (funding rounds & investors, headcount, recent signals) and every
-- business-flow write-up, exactly as returned, with where it came from and when. A profile reads
-- the newest row; Refresh fetches again and appends, so the history stays. Tracxn results are
-- stored like any other source.
CREATE TABLE IF NOT EXISTS enrichments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id  INTEGER REFERENCES companies(id),
    run_id      INTEGER,                  -- set for per-run kinds (business_flow), NULL for per-company ones
    kind        TEXT NOT NULL,            -- funding | headcount | signals | business_flow
    provider    TEXT,                     -- tracxn | web | model
    payload     TEXT NOT NULL,
    fetched_at  TEXT NOT NULL,
    fetched_by  TEXT
);
-- The same research, normalised for querying across companies. Each is a snapshot of the latest
-- lookup per company (replaced on refresh); the enrichments row above is the full history.
CREATE TABLE IF NOT EXISTS investors (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name       TEXT NOT NULL,
    type       TEXT, hq TEXT, focus TEXT, portfolio TEXT,
    source_url TEXT,
    provider   TEXT NOT NULL,             -- research (the evaluation) | tracxn | web (the funding lookup)
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS funding_rounds (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id     INTEGER NOT NULL REFERENCES companies(id),
    date TEXT, stage TEXT, amount TEXT,
    lead_investors TEXT, investors TEXT, sources TEXT,
    provider TEXT, fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS headcounts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id  INTEGER NOT NULL REFERENCES companies(id),
    count TEXT, as_of TEXT, where_found TEXT, sources TEXT,
    provider TEXT, fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_signals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id  INTEGER NOT NULL REFERENCES companies(id),
    market TEXT, category TEXT, date TEXT, who TEXT, what TEXT, figure TEXT,
    direction TEXT, relevance TEXT, sources TEXT,
    provider TEXT, fetched_at TEXT NOT NULL
);
-- Every scored criterion of a run — Siemens Fit pillars, Team & Ecosystem, Market — with its
-- level and reasoning, so they can be compared across startups without opening result_json.
CREATE TABLE IF NOT EXISTS assessment_criteria (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id     INTEGER NOT NULL REFERENCES runs(id),
    company_id INTEGER REFERENCES companies(id),
    block      TEXT NOT NULL,             -- Empower | Connect | Collaborate | team_ecosystem | market
    criterion  TEXT NOT NULL, label TEXT,
    score      REAL, max REAL, anchor TEXT, rationale TEXT
);
-- One row per siemens_tools.csv entry Empower has recommended and a web search has checked. A
-- `not_found` row is a catalog entry a reviewer should look at — the admin page lists them.
CREATE TABLE IF NOT EXISTS tool_checks (
    tool_id     TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    category    TEXT, division TEXT,
    status      TEXT NOT NULL,            -- verified | not_found | unchecked
    url TEXT, note TEXT,
    checked_at  TEXT NOT NULL,
    last_run_id INTEGER,
    times_recommended INTEGER NOT NULL DEFAULT 0
);
-- Every model call an evaluation made, for the admin dashboard's per-run token log. Written from
-- result["token_usage"] by save_run; runs saved before the log existed have no rows.
CREATE TABLE IF NOT EXISTS llm_calls (
    run_id      INTEGER NOT NULL,
    seq         INTEGER NOT NULL,
    stage       TEXT NOT NULL,
    kind        TEXT NOT NULL,            -- completion | web_search
    model       TEXT, provider TEXT,
    cached      INTEGER NOT NULL DEFAULT 0,
    ok          INTEGER NOT NULL DEFAULT 1,
    reason      TEXT,
    attempts    INTEGER NOT NULL DEFAULT 1,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    start_ms    INTEGER,                  -- offset into the run; NULL on runs logged before it existed
    PRIMARY KEY (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_enrichments ON enrichments(company_id, kind, fetched_at);
CREATE INDEX IF NOT EXISTS idx_enrichments_run ON enrichments(run_id, kind);
CREATE INDEX IF NOT EXISTS idx_criteria_run ON assessment_criteria(run_id);
CREATE INDEX IF NOT EXISTS idx_people_company ON people(company_id);
CREATE INDEX IF NOT EXISTS idx_facts_run ON evidence_facts(run_id);
CREATE INDEX IF NOT EXISTS idx_web_cache_created ON web_cache(created_at);
CREATE INDEX IF NOT EXISTS idx_searches_user ON searches(user_oid, created_at);
CREATE INDEX IF NOT EXISTS idx_searches_created ON searches(created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_oid);
CREATE INDEX IF NOT EXISTS idx_saved_views_user ON saved_views(user_oid);
-- latest_run_for_company scans runs on every evaluate; it is the hot path of the cache.
CREATE INDEX IF NOT EXISTS idx_runs_company ON runs(company);
-- ---------------- private runs: built from a reviewer's own Tracxn licence ----------------
-- Kept apart from `runs` so nothing that lists runs (Explore, the admin views, the shared
-- cache) can ever show one to anybody but its owner. They used to live only in the container's
-- Redis, which keeps nothing on disk, so every redeploy wiped them. Here they ride along in the
-- S3 copy like everything else and expire after PRIVATE_TTL_DAYS, refreshed on every update.
-- id is the negative run_id the API has always used for a private run.
CREATE TABLE IF NOT EXISTS private_runs (
    id          INTEGER PRIMARY KEY,
    user_oid    TEXT NOT NULL,
    company     TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL
);
-- Name (+ department scope) -> that reviewer's newest private run, as workspace.alias_key builds it.
CREATE TABLE IF NOT EXISTS private_aliases (
    user_oid   TEXT NOT NULL,
    alias      TEXT NOT NULL,
    run_id     INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (user_oid, alias)
);
CREATE INDEX IF NOT EXISTS idx_private_runs_user ON private_runs(user_oid, created_at);
-- ---------------- partner API keys (api/partner.py) ----------------
-- Only the SHA-256 of a key is kept: the key itself is shown once, at creation, and a copy of
-- this database cannot be used to call the API. `prefix` is what an admin recognises a key by.
CREATE TABLE IF NOT EXISTS partner_keys (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key_hash    TEXT NOT NULL UNIQUE,
    prefix      TEXT NOT NULL,
    name        TEXT NOT NULL,
    daily_limit INTEGER NOT NULL,
    created_by  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    revoked_at  TEXT
);
CREATE TABLE IF NOT EXISTS partner_usage (
    key_id INTEGER NOT NULL,
    day    TEXT NOT NULL,                 -- UTC date
    count  INTEGER NOT NULL DEFAULT 0,    -- researched calls, charged to the quota
    cached INTEGER NOT NULL DEFAULT 0,    -- calls answered from the cache, free
    llm_calls     INTEGER NOT NULL DEFAULT 0,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key_id, day)
);
"""


def _conn() -> sqlite3.Connection:
    _restore_from_s3()
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    con = sqlite3.connect(DB_PATH)
    con.executescript(_SCHEMA)
    # sfs_line names WHICH Siemens Financial Services product line applies, alongside the older
    # boolean. It is additive rather than a replacement: every row written before core/programs.py
    # existed has an sfs flag that was true regardless, and rewriting those to a line we never
    # determined would invent a finding. They read back blank, which is what we know.
    # department_id / assessment_key: a run is one startup assessed for one department against one
    # rubric and catalog version. NULL on runs written before departments existed — those are
    # the legacy runs, kept as history and never served as a department's current result.
    for col, typ in (("summary", "TEXT"), ("parent_group", "TEXT"), ("company_id", "INTEGER"),
                     ("sfs_line", "TEXT"), ("department_id", "TEXT"), ("assessment_key", "TEXT")):
        try:
            con.execute(f"ALTER TABLE runs ADD COLUMN {col} {typ}")
        except sqlite3.OperationalError:
            pass
    # Verified reviewer identity, added when the app moved to Entra ID sign-in. These stay
    # NULL on rows written before that, which is the honest record: the `reviewer` string
    # on those rows was free text the client supplied and nothing checked it. Backfilling
    # them would make unverified history indistinguishable from verified history, which is
    # the one thing an audit trail must never do.
    for col in ("reviewer_oid", "reviewer_upn", "reviewer_tid", "reviewer_source"):
        try:
            con.execute(f"ALTER TABLE overrides ADD COLUMN {col} TEXT")
        except sqlite3.OperationalError:
            pass
    # When each call started, so a run's log reads as a waterfall. NULL on older rows: we never
    # recorded it, and inventing one from the finish order would draw a chain that never ran.
    try:
        con.execute("ALTER TABLE llm_calls ADD COLUMN start_ms INTEGER")
    except sqlite3.OperationalError:
        pass
    # How long each search took. NULL on older rows rather than an estimate: the only other clock
    # is the token log, whose call times overlap and add up to more than the run took.
    try:
        con.execute("ALTER TABLE searches ADD COLUMN duration_ms INTEGER")
    except sqlite3.OperationalError:
        pass
    # partner_usage existed for a day with only `count`.
    for col in ("cached", "llm_calls", "input_tokens", "output_tokens", "total_tokens"):
        try:
            con.execute(f"ALTER TABLE partner_usage ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0")
        except sqlite3.OperationalError:
            pass
    return con


# ---------------------------------------------------------------------- web cache
# Search results and fetched site pages are cached so a re-evaluation is both fast and
# REPRODUCIBLE: DuckDuckGo returns a different mix of results run to run, which is the main
# reason two evaluations of the same startup used to disagree.
#
# Cache writes deliberately DO NOT call _upload_to_s3(): that ships the whole runs.db in a
# background thread and would fire dozens of times per evaluation (~41 searches). The rows are
# written locally and ride along on the next save_run upload, which sends the entire file
# anyway.
WEB_CACHE_TTL_DAYS = float(os.getenv("WEB_CACHE_TTL_DAYS", "7"))
# Whether a Siemens catalog tool exists is not evidence about a startup and does not go stale in a
# week: at the shared 7 days every tool cited across the corpus was searched again weekly, one
# gateway web search each, inside whichever evaluation cited it first.
_KIND_TTL_DAYS = {"tool_check": float(os.getenv("TOOL_CHECK_TTL_DAYS", "180")),
                  # A partner topic's answer (api/partner.py), shared by every partner who asks it.
                  "partner_search": float(os.getenv("PARTNER_CACHE_TTL_DAYS", "1"))}
_cache_lock = threading.Lock()


def _ttl_days(kind: str) -> float:
    return _KIND_TTL_DAYS.get(kind, WEB_CACHE_TTL_DAYS)


def _cache_conn() -> sqlite3.Connection:
    """Short-lived connection for cache access.

    Searches run in _ddg_many's daemon threads, so every cache call may come from a different
    thread; sqlite3 connections are not shareable across threads. WAL lets the readers proceed
    while a writer holds the lock."""
    con = _conn()
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA busy_timeout=5000")
    except sqlite3.OperationalError:
        pass
    return con


def cache_get(kind: str, key: str) -> "object | None":
    """Cached payload for this key, or None when absent or older than the TTL."""
    try:
        with _cache_lock, _cache_conn() as con:
            row = con.execute(
                "SELECT payload, created_at FROM web_cache WHERE key=? AND kind=?",
                (key, kind)).fetchone()
        if not row:
            return None
        age = (datetime.now(timezone.utc)
               - datetime.fromisoformat(row[1])).total_seconds() / 86400
        if age > _ttl_days(kind) or age < 0:
            return None
        return json.loads(row[0])
    except Exception:
        return None            # a cache fault must never break an evaluation


def cache_get_entry(kind: str, key: str) -> "tuple | None":
    """``(payload, created_at)`` for a live cache row, or None.

    Same lookup as `cache_get`, which already reads `created_at` to apply the TTL and then throws
    it away. Handing it back is what lets a Fact record when its evidence was ACTUALLY retrieved
    rather than when the run that replayed it happened to execute — a re-run served from cache is
    reasoning over results up to WEB_CACHE_TTL_DAYS old, and nothing said so.
    """
    try:
        with _cache_lock, _cache_conn() as con:
            row = con.execute(
                "SELECT payload, created_at FROM web_cache WHERE key=? AND kind=?",
                (key, kind)).fetchone()
        if not row:
            return None
        age = (datetime.now(timezone.utc)
               - datetime.fromisoformat(row[1])).total_seconds() / 86400
        if age > _ttl_days(kind) or age < 0:
            return None
        return json.loads(row[0]), row[1]
    except Exception:
        return None


def cache_put(kind: str, key: str, payload) -> None:
    try:
        with _cache_lock, _cache_conn() as con:
            con.execute(
                "INSERT OR REPLACE INTO web_cache (key, kind, payload, created_at) "
                "VALUES (?,?,?,?)",
                (key, kind, json.dumps(payload), _now()))
    except Exception:
        pass


def cache_purge_expired() -> int:
    """Drop rows past their kind's TTL; returns how many were removed."""
    def cutoff(days):
        return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")
    try:
        with _cache_lock, _cache_conn() as con:
            kinds = list(_KIND_TTL_DAYS)
            removed = con.execute(
                f"DELETE FROM web_cache WHERE created_at < ? AND kind NOT IN ({','.join('?' * len(kinds))})",
                (cutoff(WEB_CACHE_TTL_DAYS), *kinds)).rowcount or 0
            for kind, days in _KIND_TTL_DAYS.items():
                removed += con.execute("DELETE FROM web_cache WHERE created_at < ? AND kind = ?",
                                       (cutoff(days), kind)).rowcount or 0
            return int(removed)
    except Exception:
        return 0


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------------- private runs

PRIVATE_TTL_DAYS = 30
# The Redis index this replaced kept a reviewer's newest 100; the list keeps that bound.
PRIVATE_LIST_LIMIT = 100


def _private_expiry() -> str:
    return (datetime.now(timezone.utc) + timedelta(days=PRIVATE_TTL_DAYS)).isoformat(timespec="seconds")


def private_put(user_oid: str, run_id: int, result: dict, aliases: Iterable[str] = ()) -> None:
    """Insert or replace one reviewer's private run and point its aliases at it."""
    expires = _private_expiry()
    with _conn() as con:
        old = con.execute("SELECT created_at FROM private_runs WHERE id=? AND user_oid=?",
                          (run_id, user_oid)).fetchone()
        con.execute("INSERT OR REPLACE INTO private_runs (id, user_oid, company, result_json, "
                    "created_at, expires_at) VALUES (?,?,?,?,?,?)",
                    (run_id, user_oid, str(result.get("company", "")), json.dumps(result, default=str),
                     old[0] if old else _now(), expires))
        for alias in aliases:
            con.execute("INSERT OR REPLACE INTO private_aliases (user_oid, alias, run_id, expires_at) "
                        "VALUES (?,?,?,?)", (user_oid, alias, run_id, expires))
        # An update keeps the run's names reachable for as long as the run itself.
        con.execute("UPDATE private_aliases SET expires_at=? WHERE user_oid=? AND run_id=?",
                    (expires, user_oid, run_id))
    _upload_to_s3()


def private_fetch(user_oid: str, run_id) -> dict | None:
    """The run, only if it is this reviewer's and has not expired."""
    try:
        run_id = int(run_id)
    except (TypeError, ValueError):
        return None
    with _conn() as con:
        row = con.execute("SELECT result_json FROM private_runs WHERE id=? AND user_oid=? AND expires_at>?",
                          (run_id, user_oid, _now())).fetchone()
    return json.loads(row[0]) if row else None


def private_alias(user_oid: str, alias: str) -> int | None:
    with _conn() as con:
        row = con.execute("SELECT run_id FROM private_aliases WHERE user_oid=? AND alias=? AND expires_at>?",
                          (user_oid, alias, _now())).fetchone()
    return row[0] if row else None


def private_runs_for(user_oid: str, limit: int = PRIVATE_LIST_LIMIT) -> list[tuple[int, dict]]:
    """(run_id, result) newest first. Ordered by rowid as well, because two runs saved within the
    same second share a created_at and the newer must still come first."""
    with _conn() as con:
        rows = con.execute("SELECT id, result_json FROM private_runs WHERE user_oid=? AND expires_at>? "
                           "ORDER BY created_at DESC, rowid DESC LIMIT ?",
                           (user_oid, _now(), limit)).fetchall()
    return [(r[0], json.loads(r[1])) for r in rows]


def private_purge_expired() -> int:
    """Delete private runs past their 30 days. Uploads only when something was removed."""
    try:
        with _conn() as con:
            now = _now()
            removed = con.execute("DELETE FROM private_runs WHERE expires_at<=?", (now,)).rowcount or 0
            con.execute("DELETE FROM private_aliases WHERE expires_at<=?", (now,))
        if removed:
            _upload_to_s3()
        return int(removed)
    except Exception:
        log.warning("[store] could not purge expired private runs", exc_info=True)
        return 0


def _upsert_company(con: sqlite3.Connection, result: dict, run_id: int) -> int:
    """Create/update the canonical company row from an evaluation result."""
    p = result.get("profile", {}) or {}
    dp = result.get("deep_profile", {}) or {}
    name = str(result.get("company", "")).strip()
    vals = (str(p.get("website", "")), str(p.get("domain", "")), str(p.get("hq", "")),
            str(p.get("founded_year", "")), str(dp.get("parent_group", "")),
            str(dp.get("employees", "") or p.get("employees_count", "")),
            str(p.get("funding", "")), str(p.get("Development stage of your solution", "")))
    row = con.execute("SELECT id FROM companies WHERE name=? COLLATE NOCASE", (name,)).fetchone()
    if row:
        cid = int(row[0])
        con.execute(
            "UPDATE companies SET website=?, domain=?, hq=?, founded_year=?, parent_group=?, "
            "employees=?, funding=?, stage=?, latest_run_id=?, updated_at=? WHERE id=?",
            (*vals, run_id, _now(), cid))
    else:
        cur = con.execute(
            "INSERT INTO companies (name, website, domain, hq, founded_year, parent_group, "
            "employees, funding, stage, latest_run_id, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (name, *vals, run_id, _now(), _now()))
        cid = int(cur.lastrowid)
    return cid


def _replace_children(con: sqlite3.Connection, cid: int, run_id: int, result: dict) -> None:
    """Persist the fetched entities. People/programs/customers reflect the LATEST
    evaluation (replaced per company); evidence facts and tool matches are per-run
    history (appended, keyed by run_id)."""
    dp = result.get("deep_profile", {}) or {}
    ts = _now()
    # people / programs / customers — snapshot of current knowledge
    con.execute("DELETE FROM people WHERE company_id=?", (cid,))
    for kind, key in (("founder", "founders"), ("advisor", "advisors"), ("key_team", "key_team")):
        for x in dp.get(key, []) or []:
            if isinstance(x, dict) and str(x.get("name", "")).strip():
                con.execute(
                    "INSERT INTO people (company_id, kind, name, role, background, affiliation, "
                    "linkedin, source_url, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (cid, kind, str(x.get("name", ""))[:120], str(x.get("role", ""))[:120],
                     str(x.get("background", ""))[:400], str(x.get("affiliation", ""))[:200],
                     str(x.get("linkedin", ""))[:300], str(x.get("source_url", ""))[:500], ts))
    con.execute("DELETE FROM programs WHERE company_id=?", (cid,))
    for x in dp.get("programs", []) or []:
        if isinstance(x, dict) and str(x.get("name", "")).strip():
            con.execute("INSERT INTO programs (company_id, name, type, source_url, updated_at) "
                        "VALUES (?,?,?,?,?)",
                        (cid, str(x.get("name", ""))[:120], str(x.get("type", ""))[:40],
                         str(x.get("source_url", ""))[:500], ts))
    # customers with their verification status from this run
    ver = {str(c.get("value", "")).strip().lower(): str(c.get("status", ""))
           for c in (result.get("verification", {}) or {}).get("claims", [])
           if c.get("field") == "reference_customer"}
    con.execute("DELETE FROM reference_customers WHERE company_id=?", (cid,))
    for c in dp.get("reference_customers", []) or []:
        s = str(c).strip()
        if s:
            con.execute("INSERT INTO reference_customers (company_id, name, status, updated_at) "
                        "VALUES (?,?,?,?)", (cid, s[:120], ver.get(s.lower(), ""), ts))
    # per-run history tables
    for f in result.get("facts", []) or []:
        if isinstance(f, dict):
            con.execute(
                "INSERT INTO evidence_facts (run_id, company_id, key, value, source_url, method, "
                "source_type, confidence, verified, retrieved_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (run_id, cid, str(f.get("key", ""))[:120], str(f.get("value", ""))[:500],
                 str(f.get("source_url", ""))[:500], str(f.get("method", ""))[:40],
                 str(f.get("source_type", ""))[:20], float(f.get("confidence", 0) or 0),
                 1 if f.get("verified") in (True, "True", "true") else 0,
                 str(f.get("retrieved_at", ""))[:32]))
    for m in (result.get("fit", {}) or {}).get("matches", []) or []:
        if isinstance(m, dict) and m.get("tool"):
            con.execute(
                "INSERT INTO tool_matches (run_id, company_id, tool, division, relation, "
                "confidence, rationale) VALUES (?,?,?,?,?,?,?)",
                (run_id, cid, str(m.get("tool", ""))[:120], str(m.get("division", ""))[:80],
                 str(m.get("relation", ""))[:20], float(m.get("confidence", 0) or 0),
                 str(m.get("rationale", ""))[:400]))
    # investors the evaluation itself evidenced (the funding lookup adds its own, by provider)
    con.execute("DELETE FROM investors WHERE company_id=? AND provider='research'", (cid,))
    for x in (dp.get("commercial") or {}).get("investors") or []:
        if isinstance(x, dict) and str(x.get("name", "")).strip():
            con.execute("INSERT INTO investors (company_id, name, source_url, provider, updated_at) VALUES (?,?,?,?,?)",
                        (cid, str(x["name"])[:160], str(x.get("source_url", ""))[:500], "research", ts))
    _record_criteria(con, cid, run_id, result)
    _record_tool_checks(con, run_id, result)
    _record_llm_calls(con, run_id, result)


def _record_llm_calls(con: sqlite3.Connection, run_id: int, result: dict) -> None:
    """The run's token log, one row per model call. Replaced, so a re-backfill never doubles it."""
    con.execute("DELETE FROM llm_calls WHERE run_id=?", (run_id,))
    for seq, c in enumerate((result.get("token_usage") or {}).get("log") or []):
        if not isinstance(c, dict):
            continue
        con.execute(
            "INSERT INTO llm_calls (run_id, seq, stage, kind, model, provider, cached, ok, reason, attempts, "
            "input_tokens, output_tokens, reasoning_tokens, total_tokens, duration_ms, start_ms) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, seq, str(c.get("stage", ""))[:40], str(c.get("kind", "completion"))[:20],
             str(c.get("model", ""))[:80], str(c.get("provider", ""))[:20], int(bool(c.get("cached"))),
             int(bool(c.get("ok", True))), str(c.get("reason", ""))[:40], int(c.get("attempts") or 1),
             *(int(c.get(k) or 0) for k in ("input_tokens", "output_tokens", "reasoning_tokens",
                                             "total_tokens", "duration_ms")),
             int(c["start_ms"]) if isinstance(c.get("start_ms"), int) else None))


_TOKEN_SUMS = ("COUNT(c.seq), SUM(c.cached), SUM(1 - c.ok), SUM(c.input_tokens), SUM(c.output_tokens), "
               "SUM(c.reasoning_tokens), SUM(c.total_tokens), SUM(c.duration_ms)")
_TOKEN_KEYS = ("calls", "cached_calls", "failed_calls", "input_tokens", "output_tokens",
               "reasoning_tokens", "total_tokens", "duration_ms")


def token_usage_runs(limit: int = 100) -> dict:
    """Per-run token totals, newest first, with who asked for each run and the overall sums."""
    with _conn() as con:
        rows = con.execute(
            f"SELECT r.id, r.company, r.created_at, r.engine, r.department_id, {_TOKEN_SUMS}, "
            "(SELECT s.user_upn FROM searches s WHERE s.run_id = r.id AND s.served_from IN ('fresh','research') "
            " ORDER BY s.id LIMIT 1), "
            "(SELECT s.duration_ms FROM searches s WHERE s.run_id = r.id AND s.served_from IN ('fresh','research') "
            " ORDER BY s.id LIMIT 1) "
            "FROM runs r JOIN llm_calls c ON c.run_id = r.id GROUP BY r.id ORDER BY r.id DESC LIMIT ?",
            (int(limit),)).fetchall()
        totals = con.execute(f"SELECT COUNT(DISTINCT c.run_id), {_TOKEN_SUMS} FROM llm_calls c").fetchone()
        unlogged = con.execute("SELECT COUNT(*) FROM runs r WHERE NOT EXISTS "
                               "(SELECT 1 FROM llm_calls c WHERE c.run_id = r.id)").fetchone()[0]
    runs = [{"run_id": r[0], "company": r[1], "created_at": r[2], "engine": r[3] or "",
             "scope": "all departments" if r[4] == "*" else (r[4] or "no department"),
             **{k: int(v or 0) for k, v in zip(_TOKEN_KEYS, r[5:13])}, "requested_by": r[13] or "",
             "wall_ms": r[14]}
            for r in rows]
    return {"runs": runs, "unlogged_runs": int(unlogged),
            "totals": {"runs": int(totals[0] or 0), **{k: int(v or 0) for k, v in zip(_TOKEN_KEYS, totals[1:])}}}


def token_usage_log(run_id: int) -> list[dict]:
    """One run's model calls in the order they finished."""
    with _conn() as con:
        rows = con.execute(
            "SELECT seq, stage, kind, model, provider, cached, ok, reason, attempts, input_tokens, output_tokens, "
            "reasoning_tokens, total_tokens, duration_ms, start_ms FROM llm_calls WHERE run_id=? ORDER BY seq",
            (int(run_id),)).fetchall()
    keys = ("seq", "stage", "kind", "model", "provider", "cached", "ok", "reason", "attempts", "input_tokens",
            "output_tokens", "reasoning_tokens", "total_tokens", "duration_ms", "start_ms")
    return [{**dict(zip(keys, r)), "cached": bool(r[5]), "ok": bool(r[6])} for r in rows]


def _record_criteria(con: sqlite3.Connection, cid: int, run_id: int, result: dict) -> None:
    """Every scored criterion of the run, one row each (per-run history, appended)."""
    a = result.get("assessment") or {}
    blocks = [(name, p.get("criteria") or [], 3) for name, p in (a.get("pillars") or {}).items() if isinstance(p, dict)]
    blocks.append(("team_ecosystem", (a.get("team_ecosystem") or {}).get("criteria") or [], 5))
    blocks.append(("market", (result.get("market") or {}).get("criteria") or [], 5))
    for block, criteria, top in blocks:
        for c in criteria:
            if isinstance(c, dict) and c.get("id"):
                con.execute("INSERT INTO assessment_criteria (run_id, company_id, block, criterion, label, score, max, "
                            "anchor, rationale) VALUES (?,?,?,?,?,?,?,?,?)",
                            (run_id, cid, block, str(c["id"])[:60], str(c.get("label", ""))[:80],
                             float(c["score"]) if isinstance(c.get("score"), (int, float)) else None, top,
                             str(c.get("anchor", ""))[:300], str(c.get("rationale", ""))[:1000]))


def _record_tool_checks(con: sqlite3.Connection, run_id: int, result: dict) -> None:
    """The Empower tool checks of this run, one row per catalog tool (latest check wins)."""
    empower = ((result.get("assessment") or {}).get("pillars") or {}).get("Empower") or {}
    for c in empower.get("tool_checks") or []:
        if not isinstance(c, dict) or not c.get("id"):
            continue
        con.execute(
            "INSERT INTO tool_checks (tool_id, name, category, division, status, url, note, checked_at, last_run_id, "
            "times_recommended) VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(tool_id) DO UPDATE SET name=excluded.name, "
            "category=excluded.category, division=excluded.division, "
            # an inconclusive check never overwrites a conclusive one
            "status=CASE WHEN excluded.status='unchecked' THEN tool_checks.status ELSE excluded.status END, "
            "url=CASE WHEN excluded.status='unchecked' THEN tool_checks.url ELSE excluded.url END, "
            "note=CASE WHEN excluded.status='unchecked' THEN tool_checks.note ELSE excluded.note END, "
            "checked_at=excluded.checked_at, last_run_id=excluded.last_run_id, "
            "times_recommended=tool_checks.times_recommended+1",
            (str(c["id"])[:200], str(c.get("name", ""))[:200], str(c.get("category", ""))[:120],
             str(c.get("division", ""))[:60], str(c.get("status", "unchecked"))[:20], str(c.get("url", ""))[:500],
             str(c.get("note", ""))[:400], str(c.get("checked_at") or _now())[:32], run_id))


def _norm_alias(value: str) -> str:
    """Reduce a typed query, a resolved name or a URL to the string aliases are matched on.

    Hosts and URLs collapse to a bare domain so "https://www.phena.ai/about", "phena.ai" and
    "www.phena.ai" are one alias. Company names are left alone apart from trimming — the
    column is COLLATE NOCASE, so case needs no handling here.
    """
    s = str(value or "").strip()
    if not s:
        return ""
    if "://" in s:
        s = s.split("://", 1)[1]
    if "." in s and " " not in s:            # looks like a host, not a company name
        s = s.split("/", 1)[0]
        if s.lower().startswith("www."):
            s = s[4:]
    return s.strip().strip(".,")[:200]


def _record_alias(con: sqlite3.Connection, alias: str, cid: int) -> None:
    key = _norm_alias(alias)
    if not key:
        return
    # First writer wins: an alias already pointing somewhere is not repointed here, because
    # two companies can legitimately share a typed prefix and silently stealing the alias
    # would serve the wrong company's evaluation from cache.
    con.execute("INSERT OR IGNORE INTO company_aliases (alias, company_id, created_at) "
                "VALUES (?,?,?)", (key, cid, _now()))


def save_run(result: dict, aliases: Iterable[str] = ()) -> int:
    """Persist an evaluation. `aliases` are extra strings this company should be findable
    by — in practice the query the reviewer actually typed, which is usually NOT the name
    the pipeline resolved and stores."""
    rt = result.get("routing", {}) or {}
    sc = result.get("score", {}) or {}
    dp = result.get("deep_profile", {}) or {}
    with _conn() as con:
        cur = con.execute(
            "INSERT INTO runs (company, pillar, secondary, final_score, sfs, sfs_line, engine, "
            "created_at, result_json, summary, parent_group, department_id, assessment_key) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (str(result.get("company", "")), str(rt.get("pillar", "")),
             ",".join(rt.get("secondary", []) or []), float(sc["final_score"]) if sc.get("final_score") is not None else None,
             1 if rt.get("sfs_relevant") else 0, str(rt.get("sfs_line", ""))[:60],
             str(result.get("engine", "")),
             datetime.now(timezone.utc).isoformat(timespec="seconds"),
             json.dumps(result, default=str),
             str(result.get("summary", ""))[:300], str(dp.get("parent_group", ""))[:120],
             # An all-departments run is filed under "*", with the key covering every department;
             # result["department"] is only its recommended one.
             "*" if result.get("departments") else (result.get("department") or {}).get("id") or None,
             # A basic run carries Siemens Fit but no total: without a key it can never be the
             # current assessment latest_department_run hands an advanced search.
             None if result.get("depth") == "basic" else
             ((result.get("departments") or {}).get("assessment_key")
              or (result.get("assessment") or {}).get("assessment_key") or None)))
        run_id = int(cur.lastrowid)
        cid = _upsert_company(con, result, run_id)
        con.execute("UPDATE runs SET company_id=? WHERE id=?", (cid, run_id))
        _replace_children(con, cid, run_id, result)
        p = result.get("profile", {}) or {}
        for a in (result.get("company", ""), p.get("domain", ""), p.get("website", ""), *aliases):
            _record_alias(con, a, cid)
    _upload_to_s3()
    return run_id


def merge_assessment(result, score, department_fit, routing=None):
    result = json.loads(json.dumps(result, default=str))
    if score.get("status") == "assessed":
        if result.get("score") and result["score"] != score:
            result.setdefault("original_score", result["score"])
        result["score"] = score
    if routing and routing.get("status") == "assessed":
        result["routing"] = {**result.get("routing", {}), **routing}
    if department_fit.get("status") == "assessed":
        result.setdefault("department_assessments", {})[department_fit["department"]["id"]] = department_fit
    return result


def save_assessment(run_id, score, department_fit, routing=None):
    with _conn() as con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT result_json FROM runs WHERE id=?", (run_id,)).fetchone()
        if not row: return None
        result = merge_assessment(json.loads(row[0]), score, department_fit, routing)
        con.execute("UPDATE runs SET result_json=?, final_score=?, pillar=?, secondary=? WHERE id=?",
                    (json.dumps(result, default=str), result.get("score", {}).get("final_score"), result.get("routing", {}).get("pillar", ""), ",".join(result.get("routing", {}).get("secondary", []) or []), run_id))
    _upload_to_s3()
    return result


def complete_run(run_id: int, result: dict) -> bool:
    """A basic run's Siemens Fit, written into the run it was assessed from. False if it was not.

    A basic search returns when the profile is researched and its Siemens Fit is assessed
    afterwards (core/pipeline.assess_fit). That assessment is the rest of the same run — made from
    that run's research and nothing newer, once — so it completes the run rather than becoming a
    second one: the page a reviewer is reading keeps its address, its lookups and its place.
    Written only while the run still has no assessment, so two assessments finishing together
    leave one, and a run that already has its Siemens Fit is never rewritten."""
    rt = result.get("routing") or {}
    sc = result.get("score") or {}
    stored = {k: v for k, v in result.items() if k not in ("run_id", "run_created_at", "cached", "freshness")}
    with _conn() as con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT company_id, result_json FROM runs WHERE id=?", (run_id,)).fetchone()
        if not row or json.loads(row[1]).get("assessment"):
            return False
        con.execute(
            "UPDATE runs SET result_json=?, pillar=?, secondary=?, final_score=?, sfs=?, sfs_line=?, department_id=? "
            "WHERE id=?",
            (json.dumps(stored, default=str), str(rt.get("pillar", "")), ",".join(rt.get("secondary", []) or []),
             float(sc["final_score"]) if sc.get("final_score") is not None else None,
             1 if rt.get("sfs_relevant") else 0, str(rt.get("sfs_line", ""))[:60],
             "*" if stored.get("departments") else (stored.get("department") or {}).get("id") or None, run_id))
        if row[0] is not None:
            _record_criteria(con, row[0], run_id, stored)
        _record_tool_checks(con, run_id, stored)
        _record_llm_calls(con, run_id, stored)
    _upload_to_s3()
    return True


# ---------------------------------------------------------------------- stored research

# "team" was missing, so the team lookup's save was a silent no-op: a Refresh's finds were lost,
# and the next evaluation's carry-forward (latest_enrichment(name, "team")) never had one to read.
ENRICHMENT_KINDS = ("funding", "headcount", "signals", "business_flow", "team", "investor_industry", "customers",
                    "relations")
PER_RUN_KINDS = ("business_flow",)          # written from one run's research, so served per run


def _ensure_company(con: sqlite3.Connection, name: str) -> int:
    name = str(name or "").strip()
    row = con.execute("SELECT id FROM companies WHERE name=? COLLATE NOCASE", (name,)).fetchone()
    if row:
        return int(row[0])
    cur = con.execute("INSERT INTO companies (name, created_at, updated_at) VALUES (?,?,?)", (name, _now(), _now()))
    return int(cur.lastrowid)


def latest_enrichment(company: str, kind: str, run_id: int | None = None) -> dict | None:
    """The newest stored result of a lookup for this company (or, for per-run kinds, this run):
    {**payload, 'stored_at', 'from_store': True}, or None when it was never fetched."""
    with _conn() as con:
        if kind in PER_RUN_KINDS:
            row = con.execute("SELECT payload, fetched_at FROM enrichments WHERE run_id=? AND kind=? "
                              "ORDER BY id DESC LIMIT 1", (run_id, kind)).fetchone()
        else:
            row = con.execute("SELECT e.payload, e.fetched_at FROM enrichments e JOIN companies c ON c.id=e.company_id "
                              "WHERE c.name=? COLLATE NOCASE AND e.kind=? ORDER BY e.id DESC LIMIT 1",
                              (str(company or "").strip(), kind)).fetchone()
    if not row:
        return None
    return {**json.loads(row[0]), "stored_at": row[1], "from_store": True}


def save_enrichment(company: str, kind: str, payload: dict, *, run_id: int | None = None, user_oid: str = "") -> None:
    """Keep a lookup's result (history in `enrichments`, the latest also normalised by kind)."""
    if kind not in ENRICHMENT_KINDS or not isinstance(payload, dict):
        return
    ts = _now()
    clean = {k: v for k, v in payload.items() if k not in ("stored_at", "from_store", "note")}
    provider = str(payload.get("provider") or "")
    with _conn() as con:
        cid = _ensure_company(con, company)
        con.execute("INSERT INTO enrichments (company_id, run_id, kind, provider, payload, fetched_at, fetched_by) "
                    "VALUES (?,?,?,?,?,?,?)", (cid, run_id if kind in PER_RUN_KINDS else None, kind, provider,
                                               json.dumps(clean, default=str), ts, user_oid or None))
        src = lambda row: json.dumps(row.get("sources") or [], default=str)  # noqa: E731
        if kind == "funding":
            con.execute("DELETE FROM funding_rounds WHERE company_id=?", (cid,))
            for r in clean.get("rounds") or []:
                con.execute("INSERT INTO funding_rounds (company_id, date, stage, amount, lead_investors, investors, sources, "
                            "provider, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)",
                            (cid, r.get("date", ""), r.get("stage", ""), r.get("amount", ""),
                             json.dumps(r.get("lead_investors") or []), json.dumps(r.get("investors") or []), src(r), provider, ts))
            con.execute("DELETE FROM investors WHERE company_id=? AND provider<>'research'", (cid,))
            for i in clean.get("investors") or []:
                con.execute("INSERT INTO investors (company_id, name, type, hq, focus, portfolio, source_url, provider, updated_at) "
                            "VALUES (?,?,?,?,?,?,?,?,?)",
                            (cid, str(i.get("name", ""))[:160], i.get("type", ""), i.get("hq", ""), i.get("focus", ""),
                             json.dumps(i.get("portfolio") or []), ((i.get("sources") or [{}])[0] or {}).get("url", ""),
                             provider or "web", ts))
        elif kind == "headcount":
            con.execute("DELETE FROM headcounts WHERE company_id=?", (cid,))
            for f in clean.get("figures") or []:
                con.execute("INSERT INTO headcounts (company_id, count, as_of, where_found, sources, provider, fetched_at) "
                            "VALUES (?,?,?,?,?,?,?)", (cid, f.get("count", ""), f.get("as_of", ""), f.get("where", ""), src(f), provider, ts))
        elif kind == "signals":
            con.execute("DELETE FROM market_signals WHERE company_id=?", (cid,))
            for s in clean.get("signals") or []:
                con.execute("INSERT INTO market_signals (company_id, market, category, date, who, what, figure, direction, "
                            "relevance, sources, provider, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                            (cid, clean.get("market", ""), s.get("category", ""), s.get("date", ""), s.get("who", ""),
                             s.get("what", ""), s.get("figure", ""), s.get("direction", ""), s.get("relevance", ""),
                             src(s), provider, ts))
    _upload_to_s3()


def list_tool_checks(status: str | None = None) -> list[dict]:
    """Checked Siemens catalog tools, newest check first; `status='not_found'` is the admin's list."""
    q = ("SELECT tool_id, name, category, division, status, url, note, checked_at, last_run_id, times_recommended "
         "FROM tool_checks" + (" WHERE status=?" if status else "") + " ORDER BY checked_at DESC")
    with _conn() as con:
        rows = con.execute(q, (status,) if status else ()).fetchall()
    keys = ("tool_id", "name", "category", "division", "status", "url", "note", "checked_at", "last_run_id", "times_recommended")
    return [dict(zip(keys, r)) for r in rows]


def backfill_entities() -> int:
    """Idempotent migration: populate the normalized tables from runs saved before
    the schema existed. Returns the number of runs backfilled."""
    n = 0
    with _conn() as con:
        rows = con.execute(
            "SELECT id, result_json FROM runs WHERE company_id IS NULL ORDER BY id").fetchall()
        for run_id, blob in rows:
            try:
                result = json.loads(blob or "{}")
                if not str(result.get("company", "")).strip():
                    continue
                cid = _upsert_company(con, result, run_id)
                con.execute("UPDATE runs SET company_id=? WHERE id=?", (cid, run_id))
                _replace_children(con, cid, run_id, result)
                n += 1
            except Exception:
                continue
    return n


def backfill_assessment_records() -> int:
    """Idempotent migration: criteria, evaluation investors and tool checks for runs saved before
    those tables existed. A run that already has criteria rows is skipped, so this never doubles
    history; investors come from each company's latest run, as `_replace_children` would."""
    n = 0
    with _conn() as con:
        rows = con.execute(
            "SELECT id, company_id, result_json FROM runs WHERE company_id IS NOT NULL AND id NOT IN "
            "(SELECT DISTINCT run_id FROM assessment_criteria) ORDER BY id").fetchall()
        latest = dict(con.execute("SELECT company_id, MAX(id) FROM runs WHERE company_id IS NOT NULL "
                                  "GROUP BY company_id").fetchall())
        for run_id, cid, blob in rows:
            try:
                result = json.loads(blob or "{}")
                _record_criteria(con, cid, run_id, result)
                _record_tool_checks(con, run_id, result)
                if latest.get(cid) == run_id:
                    have = con.execute("SELECT 1 FROM investors WHERE company_id=? AND provider='research'", (cid,)).fetchone()
                    for x in [] if have else ((result.get("deep_profile") or {}).get("commercial") or {}).get("investors") or []:
                        if isinstance(x, dict) and str(x.get("name", "")).strip():
                            con.execute("INSERT INTO investors (company_id, name, source_url, provider, updated_at) "
                                        "VALUES (?,?,?,?,?)", (cid, str(x["name"])[:160],
                                                               str(x.get("source_url", ""))[:500], "research", _now()))
                n += 1
            except Exception:
                continue
    return n


def list_companies() -> list[dict]:
    """Canonical company records with their people/programs/customers rolled up."""
    with _conn() as con:
        comps = con.execute(
            "SELECT id, name, website, hq, founded_year, parent_group, employees, funding, "
            "stage, latest_run_id, updated_at FROM companies ORDER BY updated_at DESC").fetchall()
        out = []
        for c in comps:
            cid = c[0]
            people = con.execute(
                "SELECT kind, name, role, background, linkedin FROM people WHERE company_id=?",
                (cid,)).fetchall()
            progs = con.execute(
                "SELECT name, type FROM programs WHERE company_id=?", (cid,)).fetchall()
            custs = con.execute(
                "SELECT name, status FROM reference_customers WHERE company_id=?", (cid,)).fetchall()
            row = con.execute("SELECT result_json FROM runs WHERE id=?", (c[9],)).fetchone()
            latest = json.loads(row[0]) if row else {}
            latest_score = latest.get("score") or {}
            out.append({
                "id": cid, "name": c[1], "website": c[2], "hq": c[3], "founded_year": c[4],
                "parent_group": c[5], "employees": c[6], "funding": c[7], "stage": c[8],
                "latest_run_id": c[9], "updated_at": c[10],
                "final_score": latest_score.get("final_score"),
                "siemens_fit": latest_score.get("dimensions", {}).get("siemens_fit"),
                "department_assessments": latest.get("department_assessments", {}),
                "founders": [{"name": p[1], "role": p[2], "background": p[3], "linkedin": p[4]}
                             for p in people if p[0] == "founder"],
                "advisors": [{"name": p[1], "role": p[2]} for p in people if p[0] == "advisor"],
                "programs": [{"name": p[0], "type": p[1]} for p in progs],
                "reference_customers": [{"name": x[0], "status": x[1]} for x in custs],
            })
    return out


def list_runs(limit: int = 100, companies: Iterable[str] | None = None) -> list[dict]:
    """Summary rows enriched with explore-grid columns parsed from the stored result JSON
    (fine at this scale; switch to real columns if runs grow past a few thousand).

    `companies` narrows to those names (case-insensitive) before the limit applies, so a
    company's runs are found however many newer runs other companies have."""
    where, params = "", []
    if companies is not None:
        names = sorted({str(c).lower() for c in companies})
        if not names:
            return []
        # py_lower, not LOWER(): SQLite's folds ASCII only, so "Ärzte GmbH" would never match the
        # Python-lowered name it is compared with.
        where = f"WHERE py_lower(company) IN ({','.join('?' * len(names))}) "
        params = names
    with _conn() as con:
        con.create_function("py_lower", 1, lambda v: str(v or "").lower(), deterministic=True)
        rows = con.execute(
            "SELECT id, company, pillar, secondary, final_score, sfs, sfs_line, engine, created_at, "
            f"summary, parent_group, result_json FROM runs {where}ORDER BY id DESC LIMIT ?",
            (*params, limit)).fetchall()
        overridden = {r[0] for r in con.execute("SELECT DISTINCT run_id FROM overrides").fetchall()}
    out = []
    for r in rows:
        item = {"id": r[0], "company": r[1], "pillar": r[2],
                "secondary": [s for s in (r[3] or "").split(",") if s],
                "final_score": r[4], "sfs_relevant": bool(r[5]),
                "sfs_line": r[6] or "",
                "engine": r[7], "created_at": r[8],
                "summary": r[9] or "", "parent_group": r[10] or "",
                "overridden": r[0] in overridden}
        try:
            res = hydrate(json.loads(r[11] or "{}"))
            p, sc = res.get("profile", {}) or {}, res.get("score", {}) or {}
            dims = sc.get("dimensions", {}) or {}
            facts = res.get("facts", []) or []
            dep = res.get("department") or {}
            asmt = res.get("assessment") or {}
            item.update({
                "department_id": dep.get("id") or "",
                "department_label": dep.get("label") or "",
                "legacy": not dep,
                "total_status": asmt.get("total_status", "") if dep else "",
                "siemens_fit_partial": bool((asmt.get("siemens_fit") or {}).get("partial")),
                "department_assessments": res.get("department_assessments", {}),
                "hq": str(p.get("hq", "")),
                "funding": str(p.get("funding", "")),
                "founded_year": str(p.get("founded_year", "")),
                "stage": str(p.get("Development stage of your solution", "")),
                "siemens_fit": dims.get("siemens_fit", ""),
                "traction": dims.get("traction", ""),
                "evidence_count": len(facts),
                "verified_facts": sum(1 for f in facts if f.get("verified") in (True, "True", "true")),
                "confidence": (res.get("routing", {}) or {}).get("confidence", ""),
                "trend": (res.get("trend", {}) or {}).get("label", ""),
                "founders": ", ".join(f.get("name", "") for f in
                                      (res.get("deep_profile", {}) or {}).get("founders", [])
                                      if isinstance(f, dict))[:120],
                # Everything the browser needs to re-score this row under a reviewer's own
                # weighting (ui/src/scoring). Eight numbers, parsed from JSON already being
                # read here, so the grid can answer "who would we be talking to under my
                # priorities" without a round trip per row.
                "dimensions": {k: v for k, v in dims.items() if isinstance(v, (int, float))},
                "data_completeness": sc.get("data_completeness", 0),
                # The browser's re-scoring applies the same contradiction penalty the engine does,
                # so it needs the count and not just the rounded confidence it produced.
                "contradicted": sc.get("contradicted", 0),
                "fit_aligned": bool((res.get("fit", {}) or {}).get("aligned")),
                # Where the startup sits against the portfolio, so a scout can filter the grid for
                # competitors without opening every profile. Blank on runs stored before route.py
                # started reporting it.
                "stance": ((res.get("routing", {}) or {}).get("portfolio_stance") or {})
                          .get("label", ""),
                "competes": bool(((res.get("routing", {}) or {}).get("portfolio_stance") or {})
                                 .get("competes")),
            })
        except Exception:
            pass
        out.append(item)
    return out


def get_run(run_id: int) -> dict | None:
    with _conn() as con:
        row = con.execute("SELECT result_json, created_at FROM runs WHERE id=?", (run_id,)).fetchone()
    if not row:
        return None
    res = hydrate(json.loads(row[0]))
    res["run_id"] = run_id
    res["run_created_at"] = row[1]        # lets the UI show freshness + Refresh
    return res


def latest_run_for_company(company: str) -> dict | None:
    """Most recent stored evaluation for a company (case-insensitive exact name match).
    Powers the cache-first evaluate flow."""
    if not str(company).strip():
        return None
    with _conn() as con:
        row = con.execute(
            "SELECT id, created_at, result_json FROM runs WHERE LOWER(company)=LOWER(?) "
            "ORDER BY id DESC LIMIT 1", (company.strip(),)).fetchone()
    if not row:
        return None
    res = hydrate(json.loads(row[2]))
    res["run_id"] = row[0]
    res["run_created_at"] = row[1]
    return res


def runs_signature() -> tuple:
    """(newest run id, company count): changes exactly when latest_company_runs would."""
    with _conn() as con:
        return tuple(con.execute("SELECT MAX(id), COUNT(*) FROM companies").fetchone() or (None, 0)) + (
            con.execute("SELECT MAX(id) FROM runs").fetchone()[0],)


def latest_company_runs() -> list[dict]:
    """Every company's newest shared evaluation, raw (not hydrated), with ``run_id`` set.

    These are Siemens' own records of a company. Raw on
    purpose: hydrating recomputes each assessment, and the engine reads only the research. Private
    (Tracxn-licensed) runs live in another table and are never part of a shared answer.
    """
    with _conn() as con:
        rows = con.execute("SELECT r.id, r.created_at, r.result_json FROM companies c "
                           "JOIN runs r ON r.id = c.latest_run_id").fetchall()
    out = []
    for run_id, created_at, raw in rows:
        try:
            result = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(result, dict):
            out.append({**result, "run_id": run_id, "run_created_at": created_at})
    return out


def run_ref_for(name: str) -> dict | None:
    """The newest stored evaluation of ``name`` as {run_id, created_at, profile}, or None.

    For Solve a Problem, which lists up to eighteen companies and only needs to know whether one
    was already evaluated and what its header said. Resolved like the cache lookup (aliases, then
    the exact name) but never hydrated: hydrating recomputes the whole assessment per company.
    """
    key = _norm_alias(name)
    if not key:
        return None
    with _conn() as con:
        row = con.execute(
            "SELECT r.id, r.created_at, r.result_json FROM company_aliases a "
            "JOIN companies c ON c.id = a.company_id JOIN runs r ON r.id = c.latest_run_id "
            "WHERE a.alias = ?", (key,)).fetchone() or con.execute(
            "SELECT id, created_at, result_json FROM runs WHERE LOWER(company)=LOWER(?) "
            "ORDER BY id DESC LIMIT 1", (str(name).strip(),)).fetchone()
    if not row:
        return None
    try:
        profile = json.loads(row[2]).get("profile") or {}
    except (TypeError, ValueError):
        profile = {}
    return {"run_id": row[0], "created_at": row[1], "profile": profile if isinstance(profile, dict) else {}}


def prior_runs_for(name: str, limit: int = 50) -> list[dict]:
    """Every stored run of the company ``name`` resolves to, oldest first — the evidence a fresh
    evaluation carries forward (core/carry_forward.py). Not hydrated: only research is read.

    Resolved through aliases like the cache lookup, plus an exact-name match for runs written
    before company ids existed. Whether each run really is the same company is decided in the
    engine on domain, not here on name.
    """
    cid = _company_id_for(name)
    with _conn() as con:
        rows = con.execute(
            "SELECT id, created_at, result_json FROM runs WHERE company_id=? OR LOWER(company)=LOWER(?) "
            "ORDER BY created_at DESC, id DESC LIMIT ?", (cid if cid is not None else -1, str(name).strip(), limit)).fetchall()
    out = []
    for run_id, created_at, raw in reversed(rows):
        try:
            res = json.loads(raw)
        except (TypeError, ValueError):
            continue
        out.append({**res, "run_id": run_id, "run_created_at": created_at})
    return out


def _company_id_for(name: str) -> int | None:
    key = _norm_alias(name)
    with _conn() as con:
        row = con.execute("SELECT company_id FROM company_aliases WHERE alias=?", (key,)).fetchone() if key else None
        if not row:
            row = con.execute("SELECT id FROM companies WHERE LOWER(name)=LOWER(?)", (str(name).strip(),)).fetchone()
    return int(row[0]) if row and row[0] is not None else None


def _run_row(row) -> dict:
    res = hydrate(json.loads(row[2]))
    res["run_id"] = row[0]
    res["run_created_at"] = row[1]
    return res


def latest_department_run(name: str, department_id: str, assessment_key: str | None = None) -> dict | None:
    """The newest run of this company for this department — current version only when a key is
    given. Another department's run is never returned: switching departments must not surface,
    or overwrite, someone else's result."""
    cid = _company_id_for(name)
    if cid is None or not department_id:
        return None
    sql = "SELECT id, created_at, result_json FROM runs WHERE company_id=? AND department_id=?"
    args: list = [cid, department_id]
    if assessment_key:
        sql += " AND assessment_key=?"
        args.append(assessment_key)
    with _conn() as con:
        row = con.execute(sql + " ORDER BY id DESC LIMIT 1", args).fetchone()
    return _run_row(row) if row else None


def company_department_runs(name: str) -> list[dict]:
    """Latest run id per department for one company, legacy runs under department None."""
    cid = _company_id_for(name)
    if cid is None:
        return []
    with _conn() as con:
        rows = con.execute(
            "SELECT department_id, MAX(id), assessment_key FROM runs WHERE company_id=? "
            "GROUP BY department_id", (cid,)).fetchall()
    return [{"department_id": r[0], "run_id": r[1], "assessment_key": r[2]} for r in rows]


def latest_research_run(name: str) -> dict | None:
    """The newest run of the company for ANY department — its research can seed another's."""
    cid = _company_id_for(name)
    if cid is None:
        return None
    with _conn() as con:
        rows = con.execute("SELECT id, created_at, result_json FROM runs WHERE company_id=? "
                           "ORDER BY id DESC LIMIT 20", (cid,)).fetchall()
    # A basic search's run is not research another assessment can start from: it has no fit,
    # market trend or verification for the departments to be scored on.
    for row in rows:
        try:
            if json.loads(row[2]).get("depth") != "basic":
                return _run_row(row)
        except (TypeError, ValueError):
            continue
    return None


def latest_run_for_alias(name: str) -> dict | None:
    """Cache-first lookup that also resolves the strings a company is *known by*.

    `latest_run_for_company` matches the stored name exactly, which means it misses its own
    writes: /api/evaluate searches on what the reviewer typed while save_run files the run
    under the name the pipeline resolved. Aliases close that gap; the exact-name match stays
    as the fallback so runs written before company_aliases existed are still served.
    """
    key = _norm_alias(name)
    if not key:
        return None
    with _conn() as con:
        row = con.execute(
            "SELECT r.id, r.created_at, r.result_json FROM company_aliases a "
            "JOIN companies c ON c.id = a.company_id "
            "JOIN runs r ON r.id = c.latest_run_id "
            "WHERE a.alias = ?", (key,)).fetchone()
    if row:
        res = hydrate(json.loads(row[2]))
        res["run_id"] = row[0]
        res["run_created_at"] = row[1]
        return res
    return latest_run_for_company(name)


# ------------------------------------------------- per-reviewer searches & sessions
def record_search(user: dict, query: str, *, company_name: str = "", company_id: int | None = None,
                  run_id: int | None = None, served_from: str = "fresh",
                  duration_ms: int | None = None) -> None:
    """Log one evaluate call against the signed-in principal.

    Uploads to S3 like the other write paths: unlike web_cache this is an audit record and
    cannot be regenerated, so it must not sit only on a container's local disk waiting for
    someone else to trigger a save_run.
    """
    oid = str((user or {}).get("oid", "")).strip()
    if not oid:
        return
    with _conn() as con:
        con.execute(
            "INSERT INTO searches (user_oid, user_upn, query, company_id, company_name, run_id, "
            "served_from, created_at, duration_ms) VALUES (?,?,?,?,?,?,?,?,?)",
            (oid, str((user or {}).get("upn", "") or ""), str(query)[:200], company_id,
             str(company_name or "")[:200], run_id, served_from, _now(),
             int(duration_ms) if duration_ms is not None else None))
    _upload_to_s3()


def record_session(user: dict) -> None:
    """One row per successful sign-in — see the schema comment on `sessions`."""
    oid = str((user or {}).get("oid", "")).strip()
    if not oid:
        return
    with _conn() as con:
        con.execute("INSERT INTO sessions (user_oid, user_upn, started_at) VALUES (?,?,?)",
                    (oid, str((user or {}).get("upn", "") or ""), _now()))
    _upload_to_s3()


def list_user_runs(user_oid: str, limit: int = 200) -> list[dict]:
    """The reviewer's own list: one grid row per company THEY searched, newest search first.

    Built by intersecting `searches` with `list_runs` rather than by a join, so the grid rows
    stay byte-identical to the ones Explore already renders and there is one place that
    decides what a grid row contains.
    """
    oid = str(user_oid or "").strip()
    if not oid:
        return []
    with _conn() as con:
        rows = con.execute(
            "SELECT company_name, MAX(created_at) FROM searches "
            "WHERE user_oid=? AND company_name<>'' GROUP BY LOWER(company_name) "
            "ORDER BY MAX(created_at) DESC LIMIT ?", (oid, limit)).fetchall()
    if not rows:
        return []
    order = {str(r[0]).lower(): i for i, r in enumerate(rows)}
    searched_at = {str(r[0]).lower(): r[1] for r in rows}
    mine = []
    seen = set()
    # list_runs is per-RUN and a re-evaluated company has several; this list is per-company, so
    # take the first (newest — list_runs is id DESC) and drop the rest. History stays in the DB
    # and is still reachable from the profile.
    # Narrowed to this reviewer's companies: the newest N runs across everyone used to be the
    # pool, so once the team had saved enough, a reviewer's older evaluations fell off their list.
    for item in list_runs(limit=max(limit * 5, 500), companies=order):
        k = str(item.get("company", "")).lower()
        # One row per company AND department: a startup assessed for two departments is two
        # results, and the newer must not hide the older.
        pair = (k, item.get("department_id", ""))
        if k in order and pair not in seen:
            seen.add(pair)
            item["searched_at"] = searched_at[k]
            mine.append(item)
    mine.sort(key=lambda i: order[str(i["company"]).lower()])
    return mine


def _median(values: list[int]) -> int | None:
    if not values:
        return None
    mid = len(values) // 2
    return values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) // 2


def admin_overview(recent_days: int = 30, top: int = 200) -> dict:
    """Usage metrics for the admin dashboard. One connection, small aggregate queries."""
    since = (datetime.now(timezone.utc) - timedelta(days=recent_days)).isoformat(timespec="seconds")
    with _conn() as con:
        q = lambda sql, args=(): con.execute(sql, args).fetchone()[0] or 0   # noqa: E731
        sessions_total = q("SELECT COUNT(*) FROM sessions")
        sessions_recent = q("SELECT COUNT(*) FROM sessions WHERE started_at>=?", (since,))
        searches_total = q("SELECT COUNT(*) FROM searches")
        searches_recent = q("SELECT COUNT(*) FROM searches WHERE created_at>=?", (since,))
        # Both from `sessions`, so total and recent answer the same question at two scales.
        # `recent` used to count DISTINCT oid in `searches`, which made the pair incomparable:
        # a reviewer who signed in and read someone else's evaluation without searching was
        # absent from the second number and present in the first. Who searched is still worth
        # knowing, so it stays — under a name that says which of the two it is.
        users_total = q("SELECT COUNT(DISTINCT user_oid) FROM sessions")
        users_recent = q("SELECT COUNT(DISTINCT user_oid) FROM sessions WHERE started_at>=?",
                         (since,))
        searchers_recent = q("SELECT COUNT(DISTINCT user_oid) FROM searches WHERE created_at>=?",
                             (since,))
        companies_searched = q("SELECT COUNT(DISTINCT LOWER(company_name)) FROM searches "
                               "WHERE company_name<>''")
        cache_hits = q("SELECT COUNT(*) FROM searches WHERE served_from='cache'")
        # Fresh runs only: a database answer takes milliseconds and would drag the median to
        # nothing, hiding the minute-plus wait the pipeline actually costs.
        fresh_ms = sorted(r[0] for r in con.execute(
            "SELECT duration_ms FROM searches WHERE served_from='fresh' AND duration_ms IS NOT NULL "
            "AND created_at>=?", (since,)).fetchall())
        runs_total = q("SELECT COUNT(*) FROM runs")
        companies_total = q("SELECT COUNT(*) FROM companies")
        top_companies = [{"company": r[0], "searches": r[1]} for r in con.execute(
            "SELECT company_name, COUNT(*) c FROM searches WHERE company_name<>'' "
            "GROUP BY LOWER(company_name) ORDER BY c DESC, company_name LIMIT ?", (top,)).fetchall()]
        # Keyed on oid and filled from both tables, because the table is the explanation for
        # the headline count above it. Built from `searches` alone, a reviewer who has signed
        # in but never searched was counted in "Reviewers" and then missing from the list of
        # them — the kind of disagreement that makes someone distrust the whole dashboard.
        by_oid: dict[str, dict] = {}
        for oid, upn, n, companies, last_seen in con.execute(
                "SELECT user_oid, MAX(user_upn), COUNT(*), COUNT(DISTINCT LOWER(company_name)), "
                "MAX(created_at) FROM searches GROUP BY user_oid").fetchall():
            by_oid[oid] = {"upn": upn or oid, "oid": oid, "searches": n, "companies": companies,
                           "last_seen": last_seen, "sign_ins": 0, "last_sign_in": ""}
        for oid, upn, n, last_in in con.execute(
                "SELECT user_oid, MAX(user_upn), COUNT(*), MAX(started_at) "
                "FROM sessions GROUP BY user_oid").fetchall():
            row = by_oid.setdefault(oid, {"upn": upn or oid, "oid": oid, "searches": 0,
                                          "companies": 0, "last_seen": ""})
            row["sign_ins"] = n
            row["last_sign_in"] = last_in
        # The names each reviewer's searches resolved to, so the page can narrow "All companies
        # evaluated" to one reviewer. From `searches`, not `runs`: a run belongs to whoever ran
        # it first, but a reviewer served that run from the database still checked the company.
        for oid, name in con.execute(
                "SELECT user_oid, company_name FROM searches WHERE company_name<>'' "
                "GROUP BY user_oid, LOWER(company_name) ORDER BY MAX(id) DESC").fetchall():
            if oid in by_oid:
                by_oid[oid].setdefault("company_names", []).append(name)
        for row in by_oid.values():
            row.setdefault("company_names", [])
        # Not cut to `top`: the table is the list of who makes up the "Reviewers" count, and a
        # cap here silently dropped every reviewer past the tenth (a newcomer who has only
        # signed in sorts last, so it was always them). The page pages the rows instead.
        per_user = sorted(by_oid.values(),
                          key=lambda r: (r["searches"], r["sign_ins"]), reverse=True)
    return {
        "window_days": recent_days,
        "sessions": {"total": sessions_total, "recent": sessions_recent},
        "searches": {"total": searches_total, "recent": searches_recent},
        "users": {"total": users_total, "recent": users_recent,
                  "searched_recent": searchers_recent},
        "companies": {"searched": companies_searched, "evaluated": companies_total},
        "runs": runs_total,
        # The share of searches answered from the database instead of the pipeline — the
        # number that says whether the shared cache is actually earning its keep.
        "cache_hit_rate": round(cache_hits / searches_total, 3) if searches_total else 0.0,
        "evaluation_time": {"timed": len(fresh_ms), "median_ms": _median(fresh_ms),
                            "longest_ms": fresh_ms[-1] if fresh_ms else None},
        "top_companies": top_companies,
        "per_user": per_user,
    }


def list_searches(limit: int = 200) -> list[dict]:
    """The full activity log, newest first. Admin-only — see require_admin in api/auth.py."""
    with _conn() as con:
        rows = con.execute(
            "SELECT id, user_oid, user_upn, query, company_name, run_id, served_from, created_at, "
            "duration_ms FROM searches ORDER BY id DESC LIMIT ?", (max(1, min(limit, 1000)),)).fetchall()
    return [{"id": r[0], "user_oid": r[1], "user_upn": r[2] or "", "query": r[3],
             "company": r[4] or "", "run_id": r[5], "served_from": r[6] or "",
             "created_at": r[7], "duration_ms": r[8]} for r in rows]


# ------------------------------------------------------------------- assistant conversations
# One thread per reviewer and company (key "" is the dock with no startup open). The dock used to
# hold its conversation in component state, so a reload lost it and a reply that landed after the
# reviewer moved on was never seen. Private like saved views: there is no read across principals.
CHAT_KEEP = 40          # messages kept per thread; the prompt only ever reads the last few turns


def get_chat(user_oid: str, thread_key: str) -> list[dict]:
    with _conn() as con:
        row = con.execute("SELECT messages_json FROM chat_threads WHERE user_oid=? AND thread_key=?",
                          (str(user_oid), str(thread_key))).fetchone()
    try:
        msgs = json.loads(row[0]) if row else []
    except ValueError:
        return []
    return msgs if isinstance(msgs, list) else []


def append_chat(user_oid: str, thread_key: str, messages: list[dict]) -> None:
    """Add turns to a thread, keeping the newest CHAT_KEEP."""
    if not messages:
        return
    with _conn() as con:
        row = con.execute("SELECT messages_json FROM chat_threads WHERE user_oid=? AND thread_key=?",
                          (str(user_oid), str(thread_key))).fetchone()
        try:
            prior = json.loads(row[0]) if row else []
        except ValueError:
            prior = []
        merged = (prior if isinstance(prior, list) else []) + list(messages)
        con.execute(
            "INSERT INTO chat_threads (user_oid, thread_key, messages_json, updated_at) VALUES (?,?,?,?) "
            "ON CONFLICT(user_oid, thread_key) DO UPDATE SET messages_json=excluded.messages_json, "
            "updated_at=excluded.updated_at",
            (str(user_oid), str(thread_key), json.dumps(merged[-CHAT_KEEP:], default=str), _now()))
    _upload_to_s3()


def clear_chat(user_oid: str, thread_key: str) -> bool:
    with _conn() as con:
        deleted = con.execute("DELETE FROM chat_threads WHERE user_oid=? AND thread_key=?",
                              (str(user_oid), str(thread_key))).rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


# ------------------------------------------------------------------- a reviewer's own figures
MY_FIELDS = ("Employees", "Founded", "Funding", "Revenue", "Location")


def _company_key(company: str) -> str:
    return str(company or "").strip().casefold()


def list_my_fields(user_oid: str, company: str) -> list[dict]:
    with _conn() as con:
        rows = con.execute(
            "SELECT field, value, label, basis, source_url, updated_at FROM my_fields "
            "WHERE user_oid=? AND company_key=? ORDER BY field", (str(user_oid), _company_key(company))).fetchall()
    return [{"field": r[0], "value": r[1], "label": r[2], "basis": r[3], "source_url": r[4], "updated_at": r[5]} for r in rows]


def set_my_field(user_oid: str, company: str, field: str, value: str, label: str,
                 basis: str = "", source_url: str = "") -> dict:
    """Upsert one figure. The caller validates (core.chat.zorro_action); this refuses only a field
    the profile does not show, so a stray name cannot become a hidden row."""
    if field not in MY_FIELDS:
        raise ValueError(f"not a profile figure: {field}")
    ts = _now()
    with _conn() as con:
        con.execute(
            "INSERT INTO my_fields (user_oid, company_key, field, value, label, basis, source_url, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_oid, company_key, field) DO UPDATE SET "
            "value=excluded.value, label=excluded.label, basis=excluded.basis, source_url=excluded.source_url, "
            "updated_at=excluded.updated_at",
            (str(user_oid), _company_key(company), field, value, label, basis, source_url, ts))
    _upload_to_s3()
    return {"field": field, "value": value, "label": label, "basis": basis, "source_url": source_url, "updated_at": ts}


def clear_my_field(user_oid: str, company: str, field: str) -> bool:
    with _conn() as con:
        deleted = con.execute("DELETE FROM my_fields WHERE user_oid=? AND company_key=? AND field=?",
                              (str(user_oid), _company_key(company), str(field))).rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


MY_TEAM_LISTS = ("investors", "programmes", "partners", "customers")
MY_TEAM_OPS = ("add", "remove", "note")


def list_my_team(user_oid: str, company: str) -> list[dict]:
    with _conn() as con:
        rows = con.execute(
            "SELECT list, name, op, note, source_url, updated_at FROM my_team WHERE user_oid=? AND company_key=? "
            "ORDER BY list, updated_at", (str(user_oid), _company_key(company))).fetchall()
    return [{"list": r[0], "name": r[1], "op": r[2], "note": r[3], "source_url": r[4], "updated_at": r[5]} for r in rows]


def set_my_team(user_oid: str, company: str, list: str, name: str, op: str, note: str = "",
                source_url: str = "") -> dict:
    """Upsert one change. The caller validates (core.chat.zorro_team); this refuses a list or an
    operation the section does not have, so a stray value cannot become a hidden row."""
    if list not in MY_TEAM_LISTS or op not in MY_TEAM_OPS or not str(name).strip():
        raise ValueError(f"not a Team & ecosystem change: {list} {op}")
    ts = _now()
    with _conn() as con:
        con.execute(
            "INSERT INTO my_team (user_oid, company_key, list, name, op, note, source_url, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_oid, company_key, list, name) DO UPDATE SET "
            "op=excluded.op, note=excluded.note, source_url=excluded.source_url, updated_at=excluded.updated_at",
            (str(user_oid), _company_key(company), list, str(name).strip(), op, note, source_url, ts))
    _upload_to_s3()
    return {"list": list, "name": str(name).strip(), "op": op, "note": note, "source_url": source_url, "updated_at": ts}


def clear_my_team(user_oid: str, company: str, list: str, name: str) -> bool:
    with _conn() as con:
        deleted = con.execute("DELETE FROM my_team WHERE user_oid=? AND company_key=? AND list=? AND LOWER(name)=LOWER(?)",
                              (str(user_oid), _company_key(company), str(list), str(name))).rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


CANVAS_KEEP = 24


def list_canvas(user_oid: str, company: str) -> list[dict]:
    with _conn() as con:
        rows = con.execute("SELECT id, spec_json, created_at FROM my_canvas WHERE user_oid=? AND company_key=? "
                           "ORDER BY id DESC LIMIT ?", (str(user_oid), _company_key(company), CANVAS_KEEP)).fetchall()
    out = []
    for r in rows:
        try:
            out.append({**json.loads(r[1]), "id": r[0], "created_at": r[2]})
        except ValueError:
            continue
    return out


def add_canvas(user_oid: str, company: str, spec: dict) -> dict:
    ts = _now()
    with _conn() as con:
        cur = con.execute("INSERT INTO my_canvas (user_oid, company_key, spec_json, created_at) VALUES (?,?,?,?)",
                          (str(user_oid), _company_key(company), json.dumps(spec), ts))
        new_id = cur.lastrowid
        # Newest CANVAS_KEEP per reviewer and company: a canvas, not an archive.
        con.execute("DELETE FROM my_canvas WHERE user_oid=? AND company_key=? AND id NOT IN (SELECT id FROM my_canvas "
                    "WHERE user_oid=? AND company_key=? ORDER BY id DESC LIMIT ?)",
                    (str(user_oid), _company_key(company), str(user_oid), _company_key(company), CANVAS_KEEP))
    _upload_to_s3()
    return {**spec, "id": new_id, "created_at": ts}


def update_canvas(user_oid: str, company: str, item_id: int, spec: dict) -> dict | None:
    """Replace one canvas item's spec in place — a restyle or Zorro's revision of the same chart —
    keeping its id and place, rather than adding a new one beside it."""
    with _conn() as con:
        n = con.execute("UPDATE my_canvas SET spec_json=? WHERE id=? AND user_oid=? AND company_key=?",
                        (json.dumps(spec), int(item_id), str(user_oid), _company_key(company))).rowcount
        row = con.execute("SELECT created_at FROM my_canvas WHERE id=?", (int(item_id),)).fetchone() if n else None
    if not n:
        return None
    _upload_to_s3()
    return {**spec, "id": int(item_id), "created_at": row[0]}


def delete_canvas(user_oid: str, company: str, item_id: int) -> bool:
    with _conn() as con:
        deleted = con.execute("DELETE FROM my_canvas WHERE id=? AND user_oid=? AND company_key=?",
                              (int(item_id), str(user_oid), _company_key(company))).rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


# ------------------------------------------------------------------- saved views
def list_views(user_oid: str) -> list[dict]:
    with _conn() as con:
        rows = con.execute(
            "SELECT name, columns_json, filters_json, updated_at FROM saved_views "
            "WHERE user_oid=? ORDER BY updated_at DESC", (str(user_oid),)).fetchall()
    out = []
    for r in rows:
        try:
            out.append({"name": r[0], "columns": json.loads(r[1]),
                        "filters": json.loads(r[2]), "updated_at": r[3]})
        except ValueError:
            continue
    return out


def save_view(user_oid: str, name: str, columns: list, filters: dict) -> dict:
    """Upsert by (owner, name) — saving over a name replaces that view, as the UI implies."""
    name = str(name).strip()[:80]
    ts = _now()
    with _conn() as con:
        con.execute(
            "INSERT INTO saved_views (user_oid, name, columns_json, filters_json, created_at, "
            "updated_at) VALUES (?,?,?,?,?,?) "
            "ON CONFLICT(user_oid, name) DO UPDATE SET columns_json=excluded.columns_json, "
            "filters_json=excluded.filters_json, updated_at=excluded.updated_at",
            (str(user_oid), name, json.dumps(columns), json.dumps(filters), ts, ts))
    _upload_to_s3()
    return {"name": name, "columns": columns, "filters": filters, "updated_at": ts}


def delete_view(user_oid: str, name: str) -> bool:
    with _conn() as con:
        cur = con.execute("DELETE FROM saved_views WHERE user_oid=? AND name=?",
                          (str(user_oid), str(name).strip()))
        deleted = cur.rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


def delete_run(run_id: int) -> bool:
    with _conn() as con:
        cur = con.execute("DELETE FROM runs WHERE id=?", (run_id,))
        deleted = cur.rowcount > 0
    if deleted:
        _upload_to_s3()
    return deleted


# ----------------------------------------------------------------- reviewer overrides
def add_override(run_id: int, new_pillar: str, reason: str,
                 evidence_note: str = "", *, reviewer: dict | None = None) -> dict | None:
    """Record a reviewer override of the routing decision. The automated result stays
    untouched in result_json (auditability); the runs row reflects the effective pillar.

    `reviewer` is the authenticated principal (see api/auth.py), not a name the caller
    chose. It is keyword-only and optional so the scripts and tests that drive the engine
    without a web request keep working; those rows are then indistinguishable from the
    pre-SSO ones, which is correct — nobody verified them either.
    """
    r = reviewer or {}
    with _conn() as con:
        row = con.execute("SELECT pillar FROM runs WHERE id=?", (run_id,)).fetchone()
        if row is None:
            return None
        prev = row[0]
        ts = datetime.now(timezone.utc).isoformat(timespec="seconds")
        con.execute(
            "INSERT INTO overrides (run_id, prev_pillar, new_pillar, reason, evidence_note, "
            "reviewer, reviewer_oid, reviewer_upn, reviewer_tid, reviewer_source, created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, prev, new_pillar, reason, evidence_note, r.get("name", ""),
             r.get("oid"), r.get("upn"), r.get("tid"), r.get("source"), ts))
        con.execute("UPDATE runs SET pillar=? WHERE id=?", (new_pillar, run_id))
    _upload_to_s3()
    return {"run_id": run_id, "prev_pillar": prev, "new_pillar": new_pillar,
            "reason": reason, "evidence_note": evidence_note,
            "reviewer": r.get("name", ""), "verified": r.get("source") == "entra",
            "created_at": ts}


def list_overrides(run_id: int) -> list[dict]:
    with _conn() as con:
        rows = con.execute(
            "SELECT prev_pillar, new_pillar, reason, evidence_note, reviewer, created_at, "
            "reviewer_oid, reviewer_source FROM overrides WHERE run_id=? ORDER BY id",
            (run_id,)).fetchall()
    return [{"prev_pillar": r[0], "new_pillar": r[1], "reason": r[2],
             "evidence_note": r[3] or "", "reviewer": r[4] or "", "created_at": r[5],
             "reviewer_oid": r[6] or "",
             # Only an Entra-issued identity counts as verified. Rows written by the stub,
             # by a script, or before sign-in existed all read as unverified.
             "verified": r[7] == "entra"}
            for r in rows]


# ------------------------------------------------------------------ admins

def list_admins() -> list[dict]:
    """Admins granted in-app, oldest first. Read-only, so no S3 upload."""
    with _conn() as con:
        rows = con.execute(
            "SELECT upn, granted_by, granted_at, note FROM admins ORDER BY granted_at, upn"
        ).fetchall()
    return [{"upn": r[0], "granted_by": r[1], "granted_at": r[2], "note": r[3] or "",
             "source": "db"} for r in rows]


def admin_upns_from_db() -> set[str]:
    """Just the names, lowercased, for the is_admin check on every admin request.

    Separate from list_admins so the hot path does not build dicts it throws away, and so a
    caller that only needs membership cannot accidentally leak the grant metadata.
    """
    with _conn() as con:
        rows = con.execute("SELECT upn FROM admins").fetchall()
    return {str(r[0]).strip().lower() for r in rows if str(r[0]).strip()}


def grant_admin(upn: str, granted_by: str, note: str = "") -> dict | None:
    """Add an admin. Returns the new row, or None if that UPN already had a grant.

    Audit record, so it uploads like the other write paths — losing it would leave a
    privilege change on one container's local disk.
    """
    u = str(upn or "").strip().lower()
    if not u:
        return None
    ts = _now()
    with _conn() as con:
        existing = con.execute("SELECT 1 FROM admins WHERE upn=?", (u,)).fetchone()
        if existing:
            return None
        con.execute(
            "INSERT INTO admins (upn, granted_by, granted_at, note) VALUES (?,?,?,?)",
            (u, str(granted_by or "").strip().lower(), ts, str(note or "")[:200]))
    _upload_to_s3()
    return {"upn": u, "granted_by": str(granted_by or "").strip().lower(),
            "granted_at": ts, "note": str(note or "")[:200], "source": "db"}


def revoke_admin(upn: str) -> bool:
    """Remove an in-app grant. False if there was nothing to remove.

    Cannot touch an ADMIN_UPNS-seeded admin — those live in the environment, not here, which
    is exactly what makes them the recovery path.
    """
    u = str(upn or "").strip().lower()
    if not u:
        return False
    with _conn() as con:
        cur = con.execute("DELETE FROM admins WHERE upn=?", (u,))
        removed = cur.rowcount > 0
    if removed:
        _upload_to_s3()
    return removed


# ------------------------------------------------------------------ partner API keys

PARTNER_KEY_PREFIX = "vlp_"


def _partner_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def create_partner_key(name: str, created_by: str, daily_limit: int) -> tuple[str, dict]:
    """A new key and its row. The key is returned here and never again."""
    raw = PARTNER_KEY_PREFIX + secrets.token_urlsafe(32)
    row = {"name": str(name).strip()[:80], "prefix": raw[:12], "daily_limit": int(daily_limit),
           "created_by": str(created_by or "").strip().lower(), "created_at": _now(), "revoked_at": None}
    with _conn() as con:
        cur = con.execute(
            "INSERT INTO partner_keys (key_hash, prefix, name, daily_limit, created_by, created_at) "
            "VALUES (?,?,?,?,?,?)",
            (_partner_hash(raw), row["prefix"], row["name"], row["daily_limit"], row["created_by"], row["created_at"]))
        row["id"] = cur.lastrowid
    _upload_to_s3()
    return raw, row


def list_partner_keys() -> list[dict]:
    """Every key with today's and all-time usage. Never the hash."""
    with _conn() as con:
        rows = con.execute(
            "SELECT k.id, k.prefix, k.name, k.daily_limit, k.created_by, k.created_at, k.revoked_at, "
            "COALESCE(SUM(CASE WHEN u.day = ? THEN u.count END), 0), "
            "COALESCE(SUM(CASE WHEN u.day = ? THEN u.cached END), 0), "
            "COALESCE(SUM(CASE WHEN u.day = ? THEN u.total_tokens END), 0), "
            "COALESCE(SUM(u.count), 0), COALESCE(SUM(u.cached), 0), COALESCE(SUM(u.llm_calls), 0), "
            "COALESCE(SUM(u.input_tokens), 0), COALESCE(SUM(u.output_tokens), 0), COALESCE(SUM(u.total_tokens), 0) "
            "FROM partner_keys k LEFT JOIN partner_usage u ON u.key_id = k.id GROUP BY k.id ORDER BY k.id",
            (_today(),) * 3).fetchall()
    return [{"id": r[0], "prefix": r[1], "name": r[2], "daily_limit": r[3], "created_by": r[4],
             "created_at": r[5], "revoked_at": r[6], "used_today": r[7], "cached_today": r[8],
             "tokens_today": r[9], "total": {"calls": r[10], "cached_calls": r[11], "llm_calls": r[12],
                                             "input_tokens": r[13], "output_tokens": r[14],
                                             "total_tokens": r[15]}} for r in rows]


def revoke_partner_key(key_id: int) -> bool:
    with _conn() as con:
        removed = con.execute("UPDATE partner_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
                              (_now(), int(key_id))).rowcount > 0
    if removed:
        _upload_to_s3()
    return removed


def partner_key_for(raw: str) -> dict | None:
    """The active key matching ``raw``, or None."""
    if not str(raw or "").startswith(PARTNER_KEY_PREFIX):
        return None
    with _conn() as con:
        r = con.execute("SELECT id, name, daily_limit FROM partner_keys WHERE key_hash=? AND revoked_at IS NULL",
                        (_partner_hash(raw),)).fetchone()
    return {"id": r[0], "name": r[1], "daily_limit": r[2]} if r else None


def partner_consume(key_id: int, daily_limit: int) -> int | None:
    """Count one request against today's quota: the new count, or None when it is spent.

    Not uploaded per request, like the web cache: the rows ride along on the next upload.
    """
    day = _today()
    with _conn() as con:
        con.execute("PRAGMA busy_timeout=5000")
        con.execute("INSERT OR IGNORE INTO partner_usage (key_id, day, count) VALUES (?,?,0)", (key_id, day))
        if not con.execute("UPDATE partner_usage SET count = count + 1 WHERE key_id=? AND day=? AND count < ?",
                           (key_id, day, int(daily_limit))).rowcount:
            return None
        return con.execute("SELECT count FROM partner_usage WHERE key_id=? AND day=?", (key_id, day)).fetchone()[0]


def partner_used_today(key_id: int) -> int:
    with _conn() as con:
        row = con.execute("SELECT count FROM partner_usage WHERE key_id=? AND day=?", (key_id, _today())).fetchone()
    return row[0] if row else 0


def partner_refund(key_id: int) -> None:
    with _conn() as con:
        con.execute("PRAGMA busy_timeout=5000")
        con.execute("UPDATE partner_usage SET count = MAX(count - 1, 0) WHERE key_id=? AND day=?", (key_id, _today()))


def partner_record(key_id: int, *, cached: bool = False, usage: dict | None = None) -> None:
    """Add a free cached call, or a researched call's model usage, to today's row."""
    u = usage or {}
    with _conn() as con:
        con.execute("PRAGMA busy_timeout=5000")
        con.execute("INSERT OR IGNORE INTO partner_usage (key_id, day) VALUES (?,?)", (key_id, _today()))
        con.execute("UPDATE partner_usage SET cached = cached + ?, llm_calls = llm_calls + ?, "
                    "input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, "
                    "total_tokens = total_tokens + ? WHERE key_id=? AND day=?",
                    (int(cached), int(u.get("calls", 0)), int(u.get("input_tokens", 0)),
                     int(u.get("output_tokens", 0)), int(u.get("total_tokens", 0)), key_id, _today()))
