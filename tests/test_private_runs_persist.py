"""Private (Tracxn) runs and each reviewer's own list survive a redeploy.

A redeploy keeps exactly one thing: the copy of runs.db in S3. Redis in the container keeps
nothing on disk. These tests restore from that copy alone and check every reviewer gets back
what they had — and nobody else's.
"""
import json
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from api import store, workspace  # noqa: E402


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = str(tmp_path / "runs.db")
    monkeypatch.setattr(store, "DB_PATH", path)
    monkeypatch.setattr(store, "_restored", True)
    return path


def _redeploy(monkeypatch, tmp_path, db):
    """What a new container has: the snapshot that went to S3, on a fresh disk, empty Redis."""
    new = str(tmp_path / "new" / "runs.db")
    os.makedirs(os.path.dirname(new))
    store._snapshot(new)
    monkeypatch.setattr(store, "DB_PATH", new)
    from api.auth import sessions
    monkeypatch.setattr(sessions(), "_data", {})     # the new container's Redis starts empty
    return new


def test_a_private_run_comes_back_to_its_owner_after_a_redeploy(db, tmp_path, monkeypatch):
    run = workspace.private_save("alice", "Alpha", {"company": "Alpha", "source": "tracxn",
                                                    "run_created_at": "2026-10-19T10:00:00+00:00"})
    _redeploy(monkeypatch, tmp_path, db)
    assert workspace.private_get("alice", run["run_id"])["company"] == "Alpha"
    assert workspace.private_latest("alice", "alpha")["run_id"] == run["run_id"]
    assert [r["company"] for r in workspace.private_list("alice")] == ["Alpha"]
    assert workspace.private_get("bob", run["run_id"]) is None
    assert workspace.private_list("bob") == []


def test_private_runs_never_appear_in_the_shared_lists(db):
    workspace.private_save("alice", "Alpha", {"company": "Alpha", "source": "tracxn"})
    assert store.list_runs(limit=50) == []
    assert store.list_user_runs("alice") == []


def test_an_update_keeps_the_run_and_its_original_date(db):
    run = workspace.private_save("alice", "Alpha", {"company": "Alpha", "score": {}})
    with sqlite3.connect(db) as con:
        before = con.execute("SELECT created_at FROM private_runs").fetchone()[0]
    store.private_put("alice", run["run_id"], {**run, "summary": "updated"})
    assert workspace.private_get("alice", run["run_id"])["summary"] == "updated"
    with sqlite3.connect(db) as con:
        assert con.execute("SELECT created_at, COUNT(*) FROM private_runs").fetchone() == (before, 1)


def test_private_runs_still_expire_after_30_days(db):
    run = workspace.private_save("alice", "Alpha", {"company": "Alpha"})
    past = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(timespec="seconds")
    with sqlite3.connect(db) as con:
        con.execute("UPDATE private_runs SET expires_at=?", (past,))
        con.execute("UPDATE private_aliases SET expires_at=?", (past,))
    assert workspace.private_get("alice", run["run_id"]) is None
    assert workspace.private_latest("alice", "Alpha") is None
    assert workspace.private_list("alice") == []
    assert store.private_purge_expired() == 1
    with sqlite3.connect(db) as con:
        assert con.execute("SELECT COUNT(*) FROM private_runs").fetchone()[0] == 0


def test_a_new_private_run_is_30_days_from_now(db):
    workspace.private_save("alice", "Alpha", {"company": "Alpha"})
    with sqlite3.connect(db) as con:
        expires = datetime.fromisoformat(con.execute("SELECT expires_at FROM private_runs").fetchone()[0])
    assert timedelta(days=29, hours=23) < expires - datetime.now(timezone.utc) <= timedelta(days=30)


# ----------------------------------------------------------------- a reviewer's own list

def _add_runs(db, companies):
    store._conn().close()                            # create the schema
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with sqlite3.connect(db) as con:
        con.executemany("INSERT INTO runs (company, created_at, result_json) VALUES (?,?,?)",
                        [(c, now, json.dumps({"company": c})) for c in companies])


def _search(db, oid, company):
    with sqlite3.connect(db) as con:
        con.execute("INSERT INTO searches (user_oid, query, company_name, created_at) VALUES (?,?,?,?)",
                    (oid, company, company, datetime.now(timezone.utc).isoformat(timespec="seconds")))


def test_an_old_evaluation_stays_on_its_reviewers_list_however_many_came_after(db, tmp_path, monkeypatch):
    _add_runs(db, ["Wandelbots"])
    _search(db, "alice", "Wandelbots")
    _add_runs(db, [f"Other {i}" for i in range(1500)])   # the rest of the team keeps evaluating
    _redeploy(monkeypatch, tmp_path, db)
    assert [r["company"] for r in store.list_user_runs("alice")] == ["Wandelbots"]
    assert store.list_user_runs("bob") == []


def test_a_name_with_non_ascii_capitals_is_still_matched(db):
    _add_runs(db, ["Ärzte Digital"])
    _search(db, "alice", "ärzte digital")
    assert [r["company"] for r in store.list_user_runs("alice")] == ["Ärzte Digital"]
