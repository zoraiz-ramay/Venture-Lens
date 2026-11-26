"""Partner API: an external platform's topic -> up to ten web-sourced startups, by API key.

Pinned: a key is the only way in and opens nothing else; a session opens nothing here; a key is
shown once and stored as a hash; the daily quota holds and a cached answer is free; tokens are
counted per key; and every returned startup is named by a result it cites, with its description
copied from that result, a website only when linked, and each Overview fact read from a result.
"""
from __future__ import annotations

import json
import pathlib
import tempfile
import time

import pytest
from fastapi.testclient import TestClient

from api import auth, partner, security, store
from api.main import app
from core import llm as llm_mod, profile, solve


class FakeLLM:
    available, provider, model, last_error = True, "fake", "fake-model", ""

    def __init__(self, *args, completions=(), **kw):
        self.completions = list(completions)

    def complete(self, prompt, **kw):
        return self.completions.pop(0) if self.completions else ""


@pytest.fixture()
def db(monkeypatch):
    monkeypatch.setattr(store, "DB_PATH", str(pathlib.Path(tempfile.mkdtemp()) / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    monkeypatch.setattr(auth, "_seed_admins_from_file", lambda: frozenset())
    # Every test's fresh database numbers its first key 1, and the middleware's buckets outlive a test.
    monkeypatch.setattr(security, "RATE_PARTNER", (10_000, 60.0))


@pytest.fixture()
def admin(db, monkeypatch):
    monkeypatch.setenv("ADMIN_UPNS", auth.STUB_PRINCIPAL["upn"])
    c = TestClient(app)
    c.get("/api/auth/login", follow_redirects=False)
    c.headers["X-CSRF-Token"] = c.cookies.get("sea_csrf")
    return c


@pytest.fixture()
def research(monkeypatch):
    """The research step, faked and counted; it bills one model call of 120 tokens."""
    calls = []
    found = {"topic": "", "searched": 4, "considered": 12, "results": [
        {"name": f"S{i}", "website": None, "description": f"S{i} does it.", "match": "strong", "why_relevant": "",
         "evidence_quote": None, "sources": [f"https://news.example/S{i}"], "overview": {}} for i in range(10)]}

    def fake(q, llm):
        calls.append(q)
        llm_mod._record_call(kind="completion", model="m", provider="p", started=time.time(),
                             input_tokens=100, output_tokens=20)
        return {**found, "topic": q}
    monkeypatch.setattr(partner.core, "LLMClient", FakeLLM)
    monkeypatch.setattr(partner, "research_topic", fake)
    return calls


def _key(daily_limit=100) -> str:
    return store.create_partner_key("Acme Research", "test", daily_limit)[0]


def _search(key, query="predictive maintenance startups", **body):
    return TestClient(app).post("/api/partner/v1/startups/search", json={"query": query, **body},
                                headers={"Authorization": f"Bearer {key}"} if key else {})


def test_an_admin_issues_a_key_that_is_shown_once_and_stored_as_a_hash(admin):
    created = admin.post("/api/admin/partner-keys", json={"name": "Acme Research", "daily_limit": 5})
    assert created.status_code == 201
    raw = created.json()["key"]
    assert raw.startswith(store.PARTNER_KEY_PREFIX) and len(raw) > 40
    listed = admin.get("/api/admin/partner-keys")
    assert raw not in listed.text and "key_hash" not in listed.text
    assert listed.json()["keys"][0].items() >= {"name": "Acme Research", "daily_limit": 5, "used_today": 0}.items()


def test_only_an_admin_manages_keys(db, monkeypatch):
    monkeypatch.delenv("ADMIN_UPNS", raising=False)
    c = TestClient(app)
    c.get("/api/auth/login", follow_redirects=False)
    assert c.post("/api/admin/partner-keys", json={"name": "Acme"},
                  headers={"X-CSRF-Token": c.cookies.get("sea_csrf")}).status_code == 403
    assert TestClient(app).get("/api/admin/partner-keys").status_code == 401


def test_the_search_needs_a_valid_key_and_a_session_is_not_one(db, research):
    assert _search(None).status_code == 401
    assert _search("vlp_not-a-real-key").status_code == 401
    signed_in = TestClient(app)
    signed_in.get("/api/auth/login", follow_redirects=False)
    assert signed_in.post("/api/partner/v1/startups/search", json={"query": "robots"},
                          headers={"X-CSRF-Token": signed_in.cookies.get("sea_csrf")}).status_code == 401
    assert research == []


def test_a_partner_key_opens_nothing_outside_the_partner_api(db):
    headers = {"Authorization": f"Bearer {_key()}"}
    assert TestClient(app).get("/api/status", headers=headers).status_code == 401
    assert TestClient(app).get("/api/admin/partner-keys", headers=headers).status_code == 401


def test_a_revoked_key_is_refused(admin, research):
    raw = admin.post("/api/admin/partner-keys", json={"name": "Acme"}).json()
    assert _search(raw["key"]).status_code == 200
    assert admin.delete(f"/api/admin/partner-keys/{raw['id']}").status_code == 200
    assert _search(raw["key"]).status_code == 401


def test_ten_startups_by_default_and_the_limit_caps_them(db, research):
    key = _key()
    assert _search(key).json()["count"] == 10
    body = _search(key, "another topic", limit=2).json()
    assert [r["name"] for r in body["results"]] == ["S0", "S1"]
    assert body["usage"] == {"used_today": 2, "daily_limit": 100}
    assert _search(key, limit=11).status_code == 422


def test_a_repeated_topic_is_served_from_the_cache_for_free(db, research):
    key = _key()
    first = _search(key, "Battery  recycling").json()
    again = _search(key, "battery recycling").json()
    assert research == ["Battery recycling"]
    assert not first["cached"] and again["cached"] and again["results"] == first["results"]
    assert again["usage"]["used_today"] == 1
    row = store.list_partner_keys()[0]
    assert (row["used_today"], row["cached_today"]) == (1, 1)


def test_each_researched_call_records_its_tokens_against_the_key(db, research):
    key = _key()
    _search(key, "topic one")
    _search(key, "topic two")
    _search(key, "topic one")                                   # cached: no tokens
    row = store.list_partner_keys()[0]
    assert row["tokens_today"] == 240
    assert row["total"] == {"calls": 2, "cached_calls": 1, "llm_calls": 2, "input_tokens": 200,
                            "output_tokens": 40, "total_tokens": 240}


def test_a_spent_daily_quota_refuses_new_research_but_not_a_cached_answer(db, research):
    key = _key(daily_limit=1)
    assert _search(key, "topic one").status_code == 200
    refused = _search(key, "topic two")
    assert refused.status_code == 429 and refused.headers["Retry-After"]
    assert _search(key, "topic one").status_code == 200


def test_no_model_means_no_research_and_no_charge(db, research, monkeypatch):
    class Offline(FakeLLM):
        available = False
    monkeypatch.setattr(partner.core, "LLMClient", Offline)
    key = _key(daily_limit=1)
    assert _search(key).status_code == 503
    assert store.list_partner_keys()[0]["used_today"] == 0 and research == []


def test_a_provider_outage_is_a_503_and_is_not_charged(db, research, monkeypatch):
    # Seen live: the gateway rejected the key (401), every call failed and the topic came back empty.
    def outage(q, llm):
        llm_mod._record_call(kind="completion", model="m", provider="p", started=time.time(), ok=False, reason="error")
        return {"topic": q, "searched": 0, "considered": 0, "results": []}
    monkeypatch.setattr(partner, "research_topic", outage)
    key = _key(daily_limit=1)
    assert _search(key).status_code == 503
    assert store.list_partner_keys()[0]["used_today"] == 0


# ----------------------------------------------------------------- the engine
HITS = [
    {"title": "Acme Sensors predictive maintenance", "href": "https://acmesensors.io/product",
     "body": "Acme Sensors detects bearing failures from vibration data in factories."},
    {"title": "Top startups", "href": "https://news.example/top",
     "body": "Startups like BoltAI and Acme Sensors help factories cut downtime."},
    {"title": "BoltAI", "href": "https://news2.example/boltai",
     "body": "BoltAI builds maintenance copilots for factory technicians."},
    {"title": "Ferro", "href": "https://ferro.example/", "body": "Ferro Analytics sells dashboards for steel plants."},
]


def test_research_returns_sourced_matches_best_first_with_their_overview(monkeypatch):
    monkeypatch.setattr(solve, "_ddg_many", lambda queries, **kw: {k: HITS if k == "kw_0" else [] for k in queries})
    monkeypatch.setattr(solve, "save_challenge", lambda *a: pytest.fail("a partner topic is not a Siemens challenge"))
    monkeypatch.setattr(profile, "overview", lambda name, llm, website="", description="": {
        "headquarters": None, "website": "https://boltai.ai" if name == "BoltAI" else None})
    llm = FakeLLM(completions=[
        json.dumps({"restatement": "", "facets": [], "keywords": ["predictive maintenance"]}),
        json.dumps({"companies": [
            {"name": "Acme Sensors", "description": "x", "website": "https://www.acmesensors.io/about"},
            {"name": "BoltAI", "description": "x", "website": "https://boltai.com"},          # no result links it
            {"name": "GhostCo", "description": "x", "website": "https://ghost.co"},           # no result names it
            {"name": "Ferro Analytics", "description": "x", "website": "https://ferro.example"}]}),
        json.dumps({"ranked": [
            {"index": 2, "band": "possible", "reason": "Same buyers."},
            {"index": 0, "band": "strong", "reason": "Detects failures.", "quote": "detects bearing failures from vibration data"},
            {"index": 1, "band": "good", "reason": "Adjacent.", "quote": "words the result never said"}]}),
    ])
    result = solve.research_topic("Predictive maintenance in factories", llm)
    acme, bolt, ferro = result["results"]
    assert acme == {"name": "Acme Sensors", "website": "https://acmesensors.io", "match": "strong",
                    "description": HITS[0]["body"], "why_relevant": "Detects failures.",
                    "evidence_quote": "detects bearing failures from vibration data",
                    "sources": ["https://acmesensors.io/product", "https://news.example/top"],
                    "overview": {"headquarters": None}}
    # The invented boltai.com is refused; the overview's own search found the real site.
    assert bolt["name"] == "BoltAI" and bolt["website"] == "https://boltai.ai" and bolt["evidence_quote"] is None
    assert ferro["name"] == "Ferro Analytics" and ferro["match"] == "possible"
    assert result["considered"] == 3


OVERVIEW_HITS = {
    "h1": [{"title": "Acme Sensors | LinkedIn", "href": "https://www.linkedin.com/company/acme-sensors/",
            "body": "Acme Sensors. Company size 11-50 employees. Munich, Germany."}],
    "h3": [{"title": "About Acme Sensors", "href": "https://acmesensors.io/about",
            "body": "Acme Sensors was founded in 2021 in Munich, Germany."}],
}


def test_an_overview_fact_is_kept_only_with_a_source_the_search_returned(monkeypatch):
    monkeypatch.setattr(profile, "_ddg_many", lambda queries, **kw: {k: OVERVIEW_HITS.get(k, []) for k in queries})
    llm = FakeLLM(completions=[json.dumps({
        "founded_year": "2021", "founded_year_source": "https://acmesensors.io/about",
        "employees": "11-50", "employees_source": "https://www.linkedin.com/company/acme-sensors/",
        "funding": "Seed, $3M (2023)", "funding_source": "https://invented.example/acme",   # not searched
        "hq": "Munich, Germany", "hq_source": ""})])                                       # no source
    ov = profile.overview("Acme Sensors", llm, website="https://acmesensors.io")
    assert ov == {"founded_year": {"value": "2021", "source": "https://acmesensors.io/about"},
                  "employees": {"value": "11-50", "source": "https://www.linkedin.com/company/acme-sensors/"},
                  "funding": None, "headquarters": None, "website": "https://acmesensors.io",
                  "linkedin_url": "https://www.linkedin.com/company/acme-sensors/", "crunchbase_url": None}
