"""Per-reviewer lists, the shared evaluation cache, and the admin gate.

Two properties are being defended here and they pull in opposite directions: an evaluation
is shared (so a second reviewer asking about the same company costs nothing), while the
*record* of who asked is private (so one reviewer's shortlist is not visible to another).
A change that satisfies only one of those is a regression, not a trade-off.
"""
from __future__ import annotations

import os
import pathlib
import tempfile

import pytest
from fastapi.testclient import TestClient

from api import auth, store
from api.main import app


@pytest.fixture()
def db(monkeypatch):
    """A DB per test. store.DB_PATH is read at call time by _conn, so patching it works."""
    path = pathlib.Path(tempfile.mkdtemp()) / "runs.db"
    monkeypatch.setattr(store, "DB_PATH", str(path))
    # _restore_from_s3 is a no-op without credentials, but pin it so a developer with the
    # real AWS vars exported does not silently test against the production database.
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    # seed_admins.json is a real bootstrap file baked into the image (currently seeding a
    # real person) and is read unconditionally by admin_upns() — without this, "the only
    # admin left" tests below are testing against production admin data, not a clean world.
    monkeypatch.setattr(auth, "_seed_admins_from_file", lambda: frozenset())
    return path


def _result(name: str, domain: str = "") -> dict:
    return {"company": name, "found": True,
            "routing": {"pillar": "Connect", "secondary": []},
            "score": {"final_score": 71.2, "dimensions": {"traction": 60.0},
                      "data_completeness": 0.75},
            "profile": {"domain": domain}, "facts": [], "fit": {"aligned": True}}


# ------------------------------------------------------------- the shared cache

def test_a_differently_typed_query_still_hits_the_stored_run(db):
    """The bug this table exists for: /api/evaluate looked up the name the reviewer typed
    while save_run filed the run under the name the pipeline resolved, so "phena" re-ran the
    entire external pipeline for a company already sitting in the database."""
    run_id = store.save_run(_result("Phena Technologies", "phena.ai"), aliases=["phena"])

    for typed in ("phena", "PHENA", "Phena Technologies", "phena.ai", "https://www.phena.ai/about"):
        hit = store.latest_run_for_alias(typed)
        assert hit is not None, f"{typed!r} should have resolved to the stored run"
        assert hit["run_id"] == run_id


def test_an_unknown_name_is_not_resolved_to_something_else(db):
    store.save_run(_result("Phena Technologies", "phena.ai"))
    assert store.latest_run_for_alias("Some Other Company") is None


def test_an_alias_is_not_stolen_by_a_later_company(db):
    """Two startups can share a typed prefix. Repointing the alias would serve the wrong
    company's evaluation from cache, which is worse than a cache miss."""
    first = store.save_run(_result("Nordwind Robotics"), aliases=["nord"])
    store.save_run(_result("Nordsee Analytics"), aliases=["nord"])
    assert store.latest_run_for_alias("nord")["run_id"] == first


def test_runs_saved_before_aliases_existed_are_still_served(db):
    """The exact-name fallback. Simulated by writing a run and then emptying the alias
    table, which is the state every pre-existing row is in."""
    run_id = store.save_run(_result("Kilnstack"))
    with store._conn() as con:
        con.execute("DELETE FROM company_aliases")
    assert store.latest_run_for_alias("Kilnstack")["run_id"] == run_id


# ------------------------------------------------------------- private lists

def test_a_reviewer_sees_only_the_companies_they_searched(db):
    run_a = store.save_run(_result("Aeroview"))
    store.save_run(_result("Nordwind"))
    alice = {"oid": "oid-alice", "upn": "alice@siemens.com"}
    bob = {"oid": "oid-bob", "upn": "bob@siemens.com"}
    store.record_search(alice, "aeroview", company_name="Aeroview", run_id=run_a)
    store.record_search(bob, "nordwind", company_name="Nordwind")

    assert [r["company"] for r in store.list_user_runs("oid-alice")] == ["Aeroview"]
    assert [r["company"] for r in store.list_user_runs("oid-bob")] == ["Nordwind"]
    assert store.list_user_runs("oid-nobody") == []


def test_a_cached_hit_still_lands_on_the_second_reviewers_list(db):
    """The whole point of the split: Bob pays nothing for the evaluation but still gets the
    company on his own list."""
    run_id = store.save_run(_result("Aeroview"), aliases=["aero"])
    store.record_search({"oid": "oid-alice", "upn": "a@x"}, "aero",
                        company_name="Aeroview", run_id=run_id, served_from="fresh")
    store.record_search({"oid": "oid-bob", "upn": "b@x"}, "aero",
                        company_name="Aeroview", run_id=run_id, served_from="cache")

    assert [r["company"] for r in store.list_user_runs("oid-bob")] == ["Aeroview"]
    assert store.admin_overview()["cache_hit_rate"] == 0.5


def test_a_re_evaluated_company_appears_once(db):
    """The list is per-company, not per-run: list_runs holds every historical run and a
    company that has been re-evaluated three times must still be one row in the grid."""
    for _ in range(3):
        store.save_run(_result("Aeroview"))
    store.record_search({"oid": "oid-alice", "upn": "a@x"}, "aeroview", company_name="Aeroview")
    assert [r["company"] for r in store.list_user_runs("oid-alice")] == ["Aeroview"]


def test_the_grid_payload_carries_what_the_browser_needs_to_re_score(db):
    """Explore's portfolio weighting re-scores rows client-side; without these it silently
    falls back to the engine's numbers and the control looks broken rather than absent."""
    store.save_run(_result("Aeroview"))
    store.record_search({"oid": "oid-alice", "upn": "a@x"}, "aeroview", company_name="Aeroview")
    row = store.list_user_runs("oid-alice")[0]
    assert row["dimensions"] == {"traction": 60.0}
    assert row["data_completeness"] == 0.75
    assert row["fit_aligned"] is True


def test_searches_without_a_principal_are_not_recorded(db):
    """Defensive: an oid-less caller must not create rows attributable to nobody."""
    store.record_search({}, "ghost", company_name="Ghost")
    assert store.list_searches() == []


# ------------------------------------------------------------- admin metrics

def test_admin_overview_counts_users_sessions_and_searches(db):
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.record_session({"oid": "oid-bob", "upn": "bob@siemens.com"})
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.save_run(_result("Aeroview"))
    store.record_search({"oid": "oid-alice", "upn": "alice@siemens.com"}, "aeroview",
                        company_name="Aeroview")
    store.record_search({"oid": "oid-bob", "upn": "bob@siemens.com"}, "aeroview",
                        company_name="Aeroview")

    ov = store.admin_overview()
    assert ov["sessions"]["total"] == 3
    assert ov["users"]["total"] == 2            # distinct principals, not sign-ins
    assert ov["searches"]["total"] == 2
    assert ov["companies"]["searched"] == 1     # both searched the same company
    assert ov["top_companies"][0] == {"company": "Aeroview", "searches": 2}


def test_unique_sign_ins_counts_people_not_sessions(db):
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.record_session({"oid": "oid-bob", "upn": "bob@siemens.com"})

    ov = store.admin_overview()
    assert ov["sessions"]["total"] == 4         # four sign-ins
    assert ov["users"]["total"] == 2            # by two people
    assert ov["users"]["recent"] == 2           # both inside the default 30-day window


def test_recent_sign_ins_are_counted_from_sessions_not_searches(db):
    """The regression this pair exists for: `recent` used to come from `searches`, so a
    reviewer who signed in and read someone else's evaluation was missing from it."""
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})
    store.save_run(_result("Aeroview"))
    store.record_search({"oid": "oid-alice", "upn": "alice@siemens.com"}, "aeroview",
                        company_name="Aeroview")

    ov = store.admin_overview()
    assert ov["users"]["recent"] == 2           # both signed in
    assert ov["users"]["searched_recent"] == 1  # only one of them searched


def test_a_reviewer_who_never_searched_still_appears_in_the_table(db):
    """Otherwise the headline count and the list of who makes it up disagree."""
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})

    rows = {r["oid"]: r for r in store.admin_overview()["per_user"]}
    assert "oid-lurker" in rows
    assert rows["oid-lurker"]["sign_ins"] == 2
    assert rows["oid-lurker"]["searches"] == 0
    assert rows["oid-lurker"]["last_sign_in"]


def test_a_search_records_how_long_the_reviewer_waited(db):
    """Timed from when the evaluation began, so a run that sat in the queue shows that wait."""
    import time

    from api import main
    alice = {"oid": "oid-alice", "upn": "alice@siemens.com"}
    logged = {**_result("Aeroview"), "token_usage": {"log": [{"stage": "fit", "duration_ms": 30_000}]}}
    main._saved(logged, "aeroview", main.EvaluateBody(name="aeroview"), alice,
                started=time.monotonic() - 68.6)
    store.record_search(alice, "old", company_name="Old")              # logged before timing existed

    took = {s["query"]: s["duration_ms"] for s in store.list_searches()}
    assert took["aeroview"] >= 68_600
    assert took["old"] is None                                        # unknown, not instant
    # The token table shows the run's own wait beside its summed model time.
    (run,) = store.token_usage_runs()["runs"]
    assert run["wall_ms"] == took["aeroview"] and run["duration_ms"] == 30_000


def test_typical_evaluation_time_is_the_median_of_fresh_runs_only(db):
    """A database answer takes milliseconds; counting those would report the pipeline as instant."""
    alice = {"oid": "oid-alice", "upn": "alice@siemens.com"}
    for ms in (60_000, 70_000, 200_000):
        store.record_search(alice, "x", company_name="X", served_from="fresh", duration_ms=ms)
    for _ in range(5):
        store.record_search(alice, "x", company_name="X", served_from="cache", duration_ms=40)
    store.record_search(alice, "x", company_name="X", served_from="fresh")   # untimed: left out

    assert store.admin_overview()["evaluation_time"] == {"timed": 3, "median_ms": 70_000,
                                                         "longest_ms": 200_000}


def test_typical_evaluation_time_is_blank_before_anything_was_timed(db):
    assert store.admin_overview()["evaluation_time"]["median_ms"] is None


def test_searchers_are_ordered_ahead_of_sign_in_only_reviewers(db):
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})
    store.record_session({"oid": "oid-alice", "upn": "alice@siemens.com"})
    store.save_run(_result("Aeroview"))
    store.record_search({"oid": "oid-alice", "upn": "alice@siemens.com"}, "aeroview",
                        company_name="Aeroview")

    # Alice has fewer sign-ins but did the work, so she leads the table.
    assert [r["oid"] for r in store.admin_overview()["per_user"]] == ["oid-alice", "oid-lurker"]


# ------------------------------------------------------------- the admin gate

@pytest.fixture()
def signed_in(monkeypatch) -> TestClient:
    # Same isolation as the db fixture above, for the same reason: seed_admins.json is a real
    # bootstrap file baked into the image, read unconditionally by admin_upns(). Tests below
    # assert *absence* of admin access against a bare ADMIN_UPNS -- without this they depend on
    # that file's live content, not on the guard they claim to test.
    monkeypatch.setattr(auth, "_seed_admins_from_file", lambda: frozenset())
    client = TestClient(app)
    client.get("/api/auth/login", follow_redirects=False)
    return client


STUB_UPN = "e2e.reviewer@siemens.com"


def test_admin_routes_are_closed_when_admin_upns_is_unset(signed_in, monkeypatch):
    """Fail-closed. An unset allowlist means nobody is an admin — never everybody."""
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    for path in ("/api/runs", "/api/admin/overview", "/api/admin/searches"):
        assert signed_in.get(path).status_code == 403, path


def test_admin_routes_are_closed_to_a_non_listed_reviewer(signed_in, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", "someone.else@siemens.com")
    assert signed_in.get("/api/admin/overview").status_code == 403


def test_a_listed_reviewer_gets_the_dashboard(signed_in, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", f"  {STUB_UPN.upper()} , other@siemens.com ")
    assert signed_in.get("/api/admin/overview").status_code == 200
    assert signed_in.get("/api/admin/searches").status_code == 200
    assert signed_in.get("/api/runs").status_code == 200
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True


def test_me_reports_non_admin_by_default(signed_in, monkeypatch):
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is False


def test_my_searches_is_open_to_any_signed_in_reviewer(signed_in, monkeypatch):
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    res = signed_in.get("/api/my/searches")
    assert res.status_code == 200
    assert "runs" in res.json()


# ------------------------------------------------------- granting admin from inside the app
#
# Every test here takes the `db` fixture: admin rights are now partly a database row, so a
# test that shared the default DB could grant itself access and leak it into the next one.

OTHER_UPN = "colleague@siemens.com"


def _csrf(client: TestClient) -> dict:
    """Writes are double-submit CSRF protected: the readable cookie has to come back as a
    header. Without this every POST/DELETE below would 403 for the wrong reason."""
    return {"X-CSRF-Token": client.cookies.get("sea_csrf") or ""}


def test_admin_upns_can_arrive_in_the_aws_secret_blob(signed_in, monkeypatch):
    """The deployment's config channel is AWS Secrets Manager, and whether the CI hub
    explodes it into env vars or passes one JSON blob is not knowable from this repo. Reading
    only the plain env var would leave production with no admins and a bare 403 to debug."""
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    monkeypatch.setenv("APP_SECRETS", f'{{"ADMIN_UPNS": "{STUB_UPN}"}}')
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True


def test_me_exposes_your_own_upn(signed_in, monkeypatch):
    """You cannot grant access to a list keyed on UPN without being able to read your own —
    `email` is a different claim and is not guaranteed to match."""
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    assert signed_in.get("/api/auth/me").json()["user"]["upn"] == STUB_UPN


def test_grant_then_revoke_round_trip(db, signed_in, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", STUB_UPN)
    res = signed_in.post("/api/admin/admins", json={"upn": OTHER_UPN, "note": "team lead"},
                            headers=_csrf(signed_in))
    assert res.status_code == 200
    assert res.json()["upn"] == OTHER_UPN
    assert res.json()["granted_by"] == STUB_UPN

    listed = signed_in.get("/api/admin/admins").json()["admins"]
    by_upn = {a["upn"]: a for a in listed}
    assert by_upn[OTHER_UPN]["source"] == "db"
    assert by_upn[STUB_UPN]["source"] == "env"

    assert signed_in.delete(f"/api/admin/admins/{OTHER_UPN}", headers=_csrf(signed_in)).status_code == 200
    after = [a["upn"] for a in signed_in.get("/api/admin/admins").json()["admins"]]
    assert OTHER_UPN not in after


def test_a_db_granted_admin_is_really_an_admin(db, signed_in, monkeypatch):
    """The grant has to work with ADMIN_UPNS empty, or it is not a way to hand out access."""
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    store.grant_admin(STUB_UPN, granted_by="someone@siemens.com")
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True
    assert signed_in.get("/api/admin/overview").status_code == 200


def test_an_env_seeded_admin_cannot_be_revoked(db, signed_in, monkeypatch):
    """ADMIN_UPNS is the recovery path. Deleting a row that does not exist would report
    success and change nothing, which is worse than refusing."""
    monkeypatch.setenv("ADMIN_UPNS", f"{STUB_UPN},{OTHER_UPN}")
    res = signed_in.delete(f"/api/admin/admins/{OTHER_UPN}", headers=_csrf(signed_in))
    assert res.status_code == 409
    assert "ADMIN_UPNS" in res.json()["detail"]
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True


def test_the_last_admin_cannot_revoke_themselves(db, signed_in, monkeypatch):
    """Self-lockout on a fail-closed system is only repairable from the AWS console."""
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    store.grant_admin(STUB_UPN, granted_by="bootstrap@siemens.com")
    res = signed_in.delete(f"/api/admin/admins/{STUB_UPN}", headers=_csrf(signed_in))
    assert res.status_code == 409
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True


def test_revoking_yourself_is_allowed_when_someone_else_remains(db, signed_in, monkeypatch):
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    store.grant_admin(STUB_UPN, granted_by="bootstrap@siemens.com")
    store.grant_admin(OTHER_UPN, granted_by=STUB_UPN)
    assert signed_in.delete(f"/api/admin/admins/{STUB_UPN}", headers=_csrf(signed_in)).status_code == 200
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is False


def test_granting_the_same_person_twice_is_refused(db, signed_in, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", STUB_UPN)
    assert signed_in.post("/api/admin/admins", json={"upn": OTHER_UPN}, headers=_csrf(signed_in)).status_code == 200
    assert signed_in.post("/api/admin/admins", json={"upn": OTHER_UPN}, headers=_csrf(signed_in)).status_code == 409
    # and the same for someone who is already an admin via the environment
    assert signed_in.post("/api/admin/admins", json={"upn": STUB_UPN}, headers=_csrf(signed_in)).status_code == 409


@pytest.mark.parametrize("bad", ["", "   ", "not-an-email", "no domain@", "@siemens.com",
                                 "two words@siemens.com"])
def test_a_malformed_sign_in_name_is_refused(db, signed_in, monkeypatch, bad):
    """A row nobody can ever match against looks exactly like a working grant."""
    monkeypatch.setenv("ADMIN_UPNS", STUB_UPN)
    assert signed_in.post("/api/admin/admins", json={"upn": bad}, headers=_csrf(signed_in)).status_code == 422


def test_upn_matching_ignores_case_and_padding(db, signed_in, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", STUB_UPN)
    signed_in.post("/api/admin/admins", json={"upn": f"  {OTHER_UPN.upper()}  "},
                    headers=_csrf(signed_in))
    assert OTHER_UPN in store.admin_upns_from_db()


def test_the_new_admin_routes_are_closed_to_a_non_admin(db, signed_in, monkeypatch):
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    assert signed_in.get("/api/admin/admins").status_code == 403
    assert signed_in.post("/api/admin/admins", json={"upn": OTHER_UPN}, headers=_csrf(signed_in)).status_code == 403
    assert signed_in.delete(f"/api/admin/admins/{OTHER_UPN}", headers=_csrf(signed_in)).status_code == 403


def test_a_broken_admins_table_does_not_lock_out_the_seeded_admin(signed_in, monkeypatch):
    """A database failure must not be able to add access, but it must not remove the
    environment's either — that would take a working deployment down to nobody."""
    monkeypatch.setenv("ADMIN_UPNS", STUB_UPN)
    monkeypatch.setattr(store, "admin_upns_from_db",
                        lambda: (_ for _ in ()).throw(RuntimeError("disk gone")))
    assert signed_in.get("/api/auth/me").json()["user"]["is_admin"] is True


# ------------------------------------------------------------- saved views

def test_saved_views_are_scoped_to_their_owner(db):
    store.save_view("oid-alice", "Munich passes", ["company", "pillar"], {"q": "munich"})
    assert store.list_views("oid-bob") == []
    mine = store.list_views("oid-alice")
    assert len(mine) == 1
    assert mine[0]["columns"] == ["company", "pillar"]
    assert mine[0]["filters"] == {"q": "munich"}


def test_saving_over_a_name_replaces_that_view(db):
    store.save_view("oid-alice", "My view", ["a"], {"q": "x"})
    store.save_view("oid-alice", "My view", ["b"], {"q": "y"})
    views = store.list_views("oid-alice")
    assert len(views) == 1
    assert views[0]["columns"] == ["b"]


def test_deleting_someone_elses_view_does_nothing(db):
    store.save_view("oid-alice", "My view", ["a"], {})
    assert store.delete_view("oid-bob", "My view") is False
    assert len(store.list_views("oid-alice")) == 1


def test_every_reviewer_is_listed_however_many_there_are(db):
    """The table used to stop at ten, and a newcomer who has only signed in sorts last, so the
    reviewer dropped was always the newest one."""
    for i in range(12):
        store.record_search({"oid": f"oid-{i}", "upn": f"r{i}@siemens.com"}, "x", company_name="X")
    store.record_session({"oid": "oid-new", "upn": "new@siemens.com"})

    oids = [r["oid"] for r in store.admin_overview()["per_user"]]
    assert len(oids) == 13
    assert oids[-1] == "oid-new"


def test_each_reviewer_carries_the_companies_they_checked(db):
    """Including one served from the database: the run is someone else's, the check is theirs."""
    alice = {"oid": "oid-alice", "upn": "alice@siemens.com"}
    bob = {"oid": "oid-bob", "upn": "bob@siemens.com"}
    store.record_search(alice, "aeroview", company_name="Aeroview", served_from="fresh")
    store.record_search(alice, "phena", company_name="Phena")
    store.record_search(alice, "AEROVIEW", company_name="aeroview")          # same company twice
    store.record_search(bob, "aeroview", company_name="Aeroview", served_from="cache")
    store.record_search(bob, "typo", company_name="")                        # resolved to nothing
    store.record_session({"oid": "oid-lurker", "upn": "lurker@siemens.com"})

    rows = {r["oid"]: r for r in store.admin_overview()["per_user"]}
    assert sorted(n.lower() for n in rows["oid-alice"]["company_names"]) == ["aeroview", "phena"]
    assert rows["oid-bob"]["company_names"] == ["Aeroview"]
    assert rows["oid-lurker"]["company_names"] == []
