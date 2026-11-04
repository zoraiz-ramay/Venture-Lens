"""GlassDollar details on demand: one company at a time, cached for everyone, never a namesake.

The live API only answers inside the Siemens network, so the client is a fake (as in
tests/test_glassdollar_first.py): these pin the routing and the gates, not the endpoint.
"""
from __future__ import annotations

import pytest

from core import glassdollar_api as gd, web


class FakeClient:
    def __init__(self, by_domain=None, search=None, companies=None, rate_limited=False):
        self.by_domain, self.search = by_domain or {}, search or []
        self.companies, self.rate_limited = companies or {}, rate_limited
        self.calls = []

    def get_company_by_domain(self, domain):
        self.calls.append(("domain", domain))
        if self.rate_limited:
            raise gd.GlassDollarRateLimited("429")
        return self.by_domain.get(domain)

    def search_companies(self, name, limit=10):
        self.calls.append(("search", name))
        return self.search

    def get_company(self, cid):
        self.calls.append(("get", cid))
        return self.companies.get(cid)


@pytest.fixture
def setup(monkeypatch):
    store = {}
    monkeypatch.setattr(web, "_cache_get", lambda k, key: store.get((k, key)))
    monkeypatch.setattr(web, "_cache_put", lambda k, key, p: store.__setitem__((k, key), p))
    monkeypatch.setattr(web, "_cache_entry", None)
    monkeypatch.setenv("GLASSDOLLAR_API_KEY", "test")
    monkeypatch.setattr(gd, "_recent_calls", [])

    def install(client):
        monkeypatch.setattr(gd, "get_client", lambda *a, **k: client)
        return client
    return install


QANT = {"id": 7, "name": "Q.ANT", "hq": "Stuttgart, Germany", "founded_year": 2018, "funding": 1_000_000,
        "referenced_customers": ["Siemens", "Bosch"]}


def test_a_domain_lookup_returns_sourced_facts_and_the_siemens_customer_check(setup):
    setup(FakeClient(by_domain={"qant.com": QANT}))
    out = gd.lookup_details("Q.ANT", "https://www.qant.com/en")
    assert out["status"] == "used"
    assert out["facts"]["hq"] == {"value": "Stuttgart, Germany", "source": "glassdollar_api"}
    assert out["siemens_customer"] is True


def test_a_second_ask_is_served_from_the_cache_without_spending_quota(setup):
    client = setup(FakeClient(by_domain={"qant.com": QANT}))
    gd.lookup_details("Q.ANT", "qant.com")
    again = gd.lookup_details("Q.ANT", "qant.com")
    assert again["cached"] is True
    assert len(client.calls) == 1


def test_a_name_search_accepts_only_an_exact_name_never_a_namesake(setup):
    client = setup(FakeClient(search=[{"company_id": 9, "company": {"name": "Qant Labs"}}], companies={9: QANT}))
    assert gd.lookup_details("Q.ANT")["status"] == "not_found"
    assert ("get", 9) not in client.calls


def test_a_rate_limited_api_says_so_and_is_not_cached(setup):
    setup(FakeClient(rate_limited=True))
    assert gd.lookup_details("Q.ANT", "qant.com")["status"] == "rate_limited"
    ok = setup(FakeClient(by_domain={"qant.com": QANT}))
    assert gd.lookup_details("Q.ANT", "qant.com")["status"] == "used"
    assert ok.calls


def test_the_per_minute_window_stops_a_page_from_draining_the_quota(setup, monkeypatch):
    monkeypatch.setattr(gd, "DETAILS_PER_MINUTE", 1)
    setup(FakeClient(by_domain={"a.com": QANT, "b.com": QANT}))
    assert gd.lookup_details("A", "a.com")["status"] == "used"
    assert gd.lookup_details("B", "b.com")["status"] == "rate_limited"


def test_siemens_healthineers_is_not_siemens_as_a_customer():
    assert gd.siemens_among("Siemens Healthineers, Bosch") is False
    assert gd.siemens_among("Siemens AG") is True
    assert gd.siemens_among("") is None
