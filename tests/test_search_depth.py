"""Basic and advanced search (/api/evaluate depth).

A basic search researches the profile only; an advanced one adds Scoring & Fit and Market & Risk.
What must hold: an advanced request is never answered with a basic run (it has no score), a basic
request is answered by any fresh run (an advanced one holds the same profile and more), and a basic
run is never the research an advanced assessment starts from.
"""
import os
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))


@pytest.fixture()
def api(monkeypatch, tmp_path):
    from api import main, store
    monkeypatch.setattr(store, "DB_PATH", str(tmp_path / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(main, "_all_key", lambda deps: "key-1")
    monkeypatch.setattr(main, "_all_departments", lambda user: [{"id": "d1", "label": "D1"}])
    calls = []

    def fake_evaluate(name, *a, depth="advanced", **kw):
        calls.append(depth)
        base = {"found": True, "company": "Acme", "source": "web", "profile": {"website": "https://acme.test"},
                "deep_profile": {}, "facts": []}
        if depth == "basic":
            return {**base, "depth": "basic"}
        return {**base, "score": {"total": 61}, "routing": {}, "assessment_key": "key-1", "department_id": "*"}
    monkeypatch.setattr(main.core, "evaluate", fake_evaluate)
    monkeypatch.setattr(main.store, "latest_department_run",
                        lambda name, dep, key=None: next((r for r in reversed(store.prior_runs_for(name)) if "score" in r), None))
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    return client, {"X-CSRF-Token": client.cookies.get("sea_csrf")}, calls, store


def test_a_basic_search_runs_basic_and_an_advanced_one_is_never_served_it(api):
    client, headers, calls, store = api
    basic = client.post("/api/evaluate", headers=headers, json={"name": "Acme", "depth": "basic"}).json()
    assert basic["depth"] == "basic" and "score" not in basic and calls == ["basic"]
    advanced = client.post("/api/evaluate", headers=headers, json={"name": "Acme", "depth": "advanced"}).json()
    assert calls == ["basic", "advanced"] and advanced["score"]["total"] == 61     # not the basic run
    again = client.post("/api/evaluate", headers=headers, json={"name": "Acme", "depth": "basic"}).json()
    assert calls == ["basic", "advanced"] and again["cached"] is True                # the advanced run serves it


def test_a_basic_run_is_not_research_for_an_advanced_assessment(api):
    client, headers, calls, store = api
    store.save_run({"found": True, "company": "Acme", "depth": "basic", "profile": {}}, aliases=["Acme"])
    assert store.latest_research_run("Acme") is None
    store.save_run({"found": True, "company": "Acme", "score": {"total": 50}, "profile": {}}, aliases=["Acme"])
    assert store.latest_research_run("Acme")["score"]["total"] == 50


def test_older_clients_still_get_the_full_evaluation(api):
    client, headers, calls, store = api
    client.post("/api/evaluate", headers=headers, json={"name": "Acme"})
    assert calls == ["advanced"]


def test_a_basic_run_reads_back_through_the_profile_and_list_endpoints(api):
    client, headers, calls, store = api
    run_id = client.post("/api/evaluate", headers=headers, json={"name": "Acme", "depth": "basic"}).json()["run_id"]
    run = client.get(f"/api/runs/{run_id}")
    assert run.status_code == 200 and run.json()["depth"] == "basic"
    assert client.get("/api/my/searches").status_code == 200


def test_a_basic_run_with_siemens_fit_is_never_the_current_assessment(monkeypatch, tmp_path):
    """A basic run carries the departments block and its key, but no total; the stored key is what
    an advanced search's cache matches on, so a basic run is stored without one."""
    from api import store
    monkeypatch.setattr(store, "DB_PATH", str(tmp_path / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    full = {"found": True, "company": "Acme", "profile": {}, "score": {"total": 61},
            "departments": {"assessment_key": "key-1", "ranked": []}}
    store.save_run(full, aliases=["Acme"])
    store.save_run({**full, "depth": "basic", "score": {}}, aliases=["Acme"])
    assert store.latest_department_run("Acme", "*", "key-1")["score"]["total"] == 61
