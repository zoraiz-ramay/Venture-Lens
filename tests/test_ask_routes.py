"""The API side of count, list and lookup questions on the Solve page.

What is pinned: a plain problem statement still takes the shortlist path without a planning call;
a question is answered from the records the API hands the engine; narrowing and details read the
company from the reviewer's own job, never from the request.
"""
from __future__ import annotations

import pytest

from api import jobs, routes_solve
from api.auth import Principal, sessions
from core import catalogs, glassdollar_api


class Offline:
    available = False
    model = provider = base_url = ""
    last_error = ""

    def complete(self, *a, **k):
        raise AssertionError("an offline plan must not call the model")

    def embedding_model(self):
        return ""


RECORDS = [
    {"id": "rec:qant", "name": "Q.ANT", "website": "https://qant.com", "sources": ["applications"],
     "description": "Photonic quantum computing chips for industry.", "facts": {
         "hq": {"value": "Stuttgart, Germany", "source": "glassdollar_profile"}},
     "relationships": [{"kind": "siemens_customer", "label": "Siemens is a customer", "level": "sourced",
                        "detail": "Siemens pilot", "source": "evaluation", "url": "https://example.com/pilot"}],
     "run_id": None},
    {"id": "rec:grid", "name": "GridWise", "website": "", "sources": ["applications"],
     "description": "Battery analytics for grid storage operators.", "facts": {}, "relationships": [],
     "run_id": None},
]


def _user(oid):
    return Principal(oid=oid, name=oid, email=oid + "@test", upn=oid + "@test", tid="test")


def _store_job(oid, job_id, result):
    sessions().put(jobs._key(oid, job_id), {"id": job_id, "kind": "solve", "query": result.get("question", ""),
                                            "status": "complete", "result": result, "updated_at": 0}, 60)


@pytest.fixture
def answered(monkeypatch):
    monkeypatch.setattr(routes_solve, "siemens_records", lambda applications: [dict(r) for r in RECORDS])
    question = "How many startups work in quantum?"
    plan = routes_solve.plan_for(question, Offline())
    result = routes_solve.run_question(question, plan, user=_user("ask-owner"), llm=Offline(), tracxn=None,
                                       applications=catalogs.applications_catalog_from_df(None))
    _store_job("ask-owner", "ask-1", result)
    return result


def test_a_problem_statement_keeps_the_shortlist_path_without_a_planning_call():
    assert routes_solve.plan_for("We need to predict failures on legacy PLC lines.", Offline()) is None


def test_a_count_question_is_answered_from_siemens_records_and_says_the_market_is_not_connected(answered):
    assert answered["kind"] == "answer"
    assert [r["name"] for r in answered["siemens"]["records"]] == ["Q.ANT"]
    assert answered["siemens"]["total"] == 1
    assert answered["market"]["status"] == "not_connected" and answered["market"]["total"] is None


def test_details_look_up_only_a_company_the_job_contains(answered, monkeypatch):
    asked = []
    monkeypatch.setattr(glassdollar_api, "lookup_details",
                        lambda name, website="": asked.append((name, website)) or {"status": "used", "facts": {}})
    out = routes_solve.company_details("ask-1", routes_solve.DetailsBody(id="rec:qant"), _user("ask-owner"))
    assert out["id"] == "rec:qant" and asked == [("Q.ANT", "https://qant.com")]
    with pytest.raises(Exception) as missing:
        routes_solve.company_details("ask-1", routes_solve.DetailsBody(id="rec:not-listed"), _user("ask-owner"))
    assert missing.value.status_code == 404
    with pytest.raises(Exception) as other:
        routes_solve.company_details("ask-1", routes_solve.DetailsBody(id="rec:qant"), _user("ask-intruder"))
    assert other.value.status_code == 404


def test_narrowing_filters_the_stored_answer_and_an_empty_body_restores_it(answered):
    user = _user("ask-owner")
    narrowed = routes_solve.narrow_answer("ask-1", routes_solve.NarrowBody(filters={"countries": ["France"]}), user)
    assert narrowed["siemens"]["total"] == 0
    restored = routes_solve.narrow_answer("ask-1", routes_solve.NarrowBody(), user)
    assert restored["siemens"]["total"] == 1


def test_only_an_answer_can_be_narrowed():
    _store_job("ask-owner", "find-1", {"problem": "x", "applicants": [], "market": []})
    with pytest.raises(Exception) as wrong:
        routes_solve.narrow_answer("find-1", routes_solve.NarrowBody(), _user("ask-owner"))
    assert wrong.value.status_code == 409


def test_run_solve_sends_a_question_down_the_answer_path(monkeypatch):
    import api.main as main
    monkeypatch.setattr(main, "applications_catalog", lambda: catalogs.applications_catalog_from_df(None))
    monkeypatch.setattr(main.core, "LLMClient", lambda *a, **k: Offline())
    monkeypatch.setattr(routes_solve, "siemens_records", lambda applications: [dict(r) for r in RECORDS])
    monkeypatch.setattr(main, "solve_problem", lambda *a, **k: pytest.fail("a count question took the shortlist path"))
    seen = []
    result = main.run_solve(main.SolveBody(problem="How many startups work in quantum?"), _user("ask-dispatch"),
                            on_partial=lambda section, data: seen.append(section))
    assert result["kind"] == "answer" and result["siemens"]["total"] == 1
    assert "plan" in seen and "siemens" in seen


def test_verify_runs_on_the_reviewers_own_answer_and_stores_what_it_found(answered, monkeypatch):
    from core import ask_present, web
    calls = []

    def fake(result, ids=None, limit=10):
        calls.append((ids, limit, web._cache_private.get()))
        return {**result, "market": {**result["market"], "verified": {"checked": 0, "with_relationship": 0}}}
    monkeypatch.setattr(ask_present, "verify_market", fake)
    out = routes_solve.verify_market("ask-1", routes_solve.VerifyBody(ids=["mkt:a"], limit=3), _user("ask-owner"))
    assert out["market"]["verified"]["checked"] == 0
    assert calls == [(["mkt:a"], 3, True)]          # Tracxn names never reach the shared cache
    stored = sessions().get(jobs._key("ask-owner", "ask-1"))["result"]
    assert stored["market"]["verified"] == {"checked": 0, "with_relationship": 0}
    with pytest.raises(Exception) as other:
        routes_solve.verify_market("ask-1", routes_solve.VerifyBody(), _user("ask-intruder"))
    assert other.value.status_code == 404
