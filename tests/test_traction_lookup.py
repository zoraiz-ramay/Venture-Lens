"""Funding rounds, investor profiles and headcounts looked up on request (core/traction_lookup.py).

Everything is faked — Tracxn needs a reviewer's own OAuth token and a web search costs a model
call. What is pinned is the order (Tracxn, then the model's web search, never memory) and the
grounding: a value survives only if the gathered research states it, and a web row only if it
cites a source the search used.
"""
from __future__ import annotations

import json
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from core import traction_lookup as L
from core.llm import LLMClient, _cite

WEB_TEXT = ("FUNDING ROUNDS: February 2025, Seed Round, €2.8 million, led by LEA Partners with 468 Capital [1].\n"
            "INVESTORS: LEA Partners is a private equity and venture capital firm in Karlsruhe, Germany [2].")
WEB = {"text": WEB_TEXT, "sources": [{"title": "tech.eu", "url": "https://tech.eu/a"},
                                     {"title": "pitchbook.com", "url": "https://pitchbook.com/b"}], "queries": []}
EXTRACTED = {"rounds": [
    {"date": "February 2025", "stage": "Seed Round", "amount": "€2.8 million", "lead_investors": ["LEA Partners"],
     "investors": ["468 Capital", "Sequoia"], "citations": [1]},                 # Sequoia is not in the text
    {"date": "2021", "stage": "Series A", "amount": "€40 million", "citations": [9]},   # cites nothing real
], "investors": [
    {"name": "LEA Partners", "type": "private equity and venture capital firm", "hq": "Karlsruhe, Germany",
     "focus": "B2B software", "portfolio": [], "citations": [2]},              # focus not in the text
    {"name": "Invented Ventures", "type": "venture capital firm", "citations": [2]}]}


def model(web=WEB, extracted=EXTRACTED):
    llm = Mock(available=True)
    llm.web_answer.return_value = web
    llm.complete.return_value = json.dumps(extracted)
    llm.parse_json = LLMClient.parse_json
    return llm


@pytest.fixture(autouse=True)
def no_cache(monkeypatch):
    monkeypatch.setattr(L.web, "_cached", lambda *a, **k: None)
    monkeypatch.setattr(L.web, "_store", lambda *a, **k: None)


def test_a_web_answer_keeps_only_what_the_research_states_and_cites():
    out = L.funding_details("Bliro", website="https://www.bliro.io", llm=model())
    assert out["provider"] == "web"
    [row] = out["rounds"]                                        # the uncited Series A is dropped
    assert row["amount"] == "€2.8 million" and row["lead_investors"] == ["LEA Partners"]
    assert row["investors"] == ["468 Capital"]                   # Sequoia never appeared in the research
    assert [s["url"] for s in row["sources"]] == ["https://tech.eu/a"]
    [lea] = out["investors"]                                     # an investor the research never named is dropped
    assert lea["type"] == "Private equity" and lea["type_detail"] == "private equity and venture capital firm"
    assert lea["hq"] == "Karlsruhe, Germany" and lea["focus"] == ""
    assert {s["url"] for s in out["sources"]} == {"https://tech.eu/a", "https://pitchbook.com/b"}


def test_tracxn_answers_first_and_the_web_is_not_searched():
    llm = model(extracted={"rounds": [{"date": "2025", "stage": "Seed", "amount": "USD 2.9M", "citations": []}], "investors": []})
    tracxn = Mock()
    tracxn.research.return_value = [{"tool": "company", "text": "Seed round 2025: USD 2.9M", "companies": []}]
    out = L.funding_details("Bliro", llm=llm, tracxn=tracxn)
    assert out["provider"] == "tracxn" and out["rounds"][0]["sources"] == [{"title": "Tracxn", "url": ""}]
    llm.web_answer.assert_not_called()


@pytest.mark.parametrize("tracxn_result, note", [(RuntimeError("down"), "Tracxn could not be reached"),
                                                 ([], "Tracxn had nothing on this")])
def test_tracxn_failure_or_silence_falls_back_to_web_search_and_says_so(tracxn_result, note):
    tracxn = Mock()
    if isinstance(tracxn_result, Exception):
        tracxn.research.side_effect = tracxn_result
    else:
        tracxn.research.return_value = tracxn_result
    out = L.funding_details("Bliro", llm=model(), tracxn=tracxn)
    assert out["provider"] == "web" and out["note"].startswith(note)


def test_without_web_search_nothing_is_filled_in_from_memory():
    llm = model(web=None)
    out = L.funding_details("Bliro", llm=llm)
    assert out["provider"] == "none" and out["rounds"] == [] and "never filled in from the model's memory" in out["note"]
    llm.complete.assert_not_called()


def test_a_headcount_needs_a_figure_the_research_states():
    text = "LinkedIn lists 11-50 employees as of 2025 [1]. The team is small and growing [1]."
    llm = model(web={"text": text, "sources": [{"title": "linkedin.com", "url": "https://linkedin.com/c"}], "queries": []},
                extracted={"figures": [{"count": "11-50", "as_of": "2025", "where": "LinkedIn", "citations": [1]},
                                       {"count": "small", "citations": [1]},
                                       {"count": "42", "where": "company site", "citations": [1]}]})
    out = L.headcount_details("Bliro", llm=llm)
    assert [f["count"] for f in out["figures"]] == ["11-50"]
    assert out["figures"][0]["where"] == "LinkedIn" and out["figures"][0]["sources"][0]["url"] == "https://linkedin.com/c"


def test_grounding_keeps_pages_and_drops_utility_chunks():
    text = "Rockstart is in Amsterdam."
    chunks = [{"web": {"uri": "https://x", "title": "Current time information in Munich, DE."}},
              {"web": {"uri": "https://y", "title": "rockstart.com"}}]
    cited, sources = _cite(text, [{"segment": {"endIndex": len(text)}, "groundingChunkIndices": [0, 1]}], chunks)
    assert cited == "Rockstart is in Amsterdam.[1]" and [s["url"] for s in sources] == ["https://y"]


@pytest.fixture()
def temp_db(monkeypatch, tmp_path):
    """A database of the test's own: the endpoint now stores what it fetches."""
    from api import store
    monkeypatch.setattr(store, "DB_PATH", str(tmp_path / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    return store


def test_the_endpoint_uses_the_reviewers_tracxn_and_names_only_known_lookups(monkeypatch, temp_db, poll):
    from api import main, store
    run_id = store.save_run({"company": "Lookup Test GmbH", "found": True, "profile": {"website": "https://lookup.test"}})
    seen = {}
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: "tracxn-client")
    monkeypatch.setattr(L, "lookup", lambda spec, company, **kw: seen.update(kw, spec=spec["name"], company=company) or {"provider": "tracxn"})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    assert poll(client, f"/api/runs/{run_id}/lookup/headcount", headers).json() == {"provider": "tracxn"}
    assert seen == {"spec": "headcount", "company": "Lookup Test GmbH", "website": "https://lookup.test",
                    "llm": seen["llm"], "tracxn": "tracxn-client", "refresh": False}
    assert client.post(f"/api/runs/{run_id}/lookup/valuation", headers=headers).status_code == 422


def test_a_fetched_lookup_is_stored_and_served_from_the_database_until_refresh(monkeypatch, temp_db, poll):
    from api import main, store
    run_id = store.save_run({"company": "Stored Lookup GmbH", "found": True, "profile": {}})
    calls = []
    payload = {"provider": "web", "note": "", "sources": [], "rounds": [{"date": "2025", "stage": "Seed", "amount": "€2M",
               "lead_investors": ["Acme VC"], "investors": [], "sources": [{"title": "t", "url": "https://t"}]}],
               "investors": [{"name": "Acme VC", "type": "Venture capital", "hq": "Berlin", "focus": "", "portfolio": [],
                              "sources": [{"url": "https://acme.vc"}]}]}
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(L, "lookup", lambda spec, company, **kw: calls.append(kw["refresh"]) or dict(payload))
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    first = poll(client, f"/api/runs/{run_id}/lookup/funding", headers).json()
    second = client.post(f"/api/runs/{run_id}/lookup/funding", headers=headers).json()
    assert calls == [False] and "from_store" not in first
    assert second["from_store"] is True and second["rounds"][0]["amount"] == "€2M"     # served, not searched
    poll(client, f"/api/runs/{run_id}/lookup/funding?refresh=true", headers)
    assert calls == [False, True]                                                     # Refresh searches again
    with store._conn() as con:
        assert con.execute("SELECT count(*) FROM enrichments WHERE kind='funding'").fetchone()[0] == 2   # history kept
        assert con.execute("SELECT amount FROM funding_rounds").fetchall() == [("€2M",)]
        assert con.execute("SELECT name, provider FROM investors").fetchall() == [("Acme VC", "web")]


# ------------------------------------------------------------------ the Team & ecosystem and customer agents

IND_TEXT = ("SECTOR: humanoid robotics.\n"
            "Figure, September 2025, $1 billion, led by Parkway Venture Capital with NVIDIA and Intel Capital [1].\n"
            "Apptronik, February 2025, $350 million, led by B Capital with Google [1].\n"
            "Humanoid, July 2026, $152 million, led by Prime Movers Lab with NVIDIA and Bosch [2].\n"
            "Unitree, 2025, amount not disclosed, Tencent [1].")
IND_WEB = {"text": IND_TEXT, "sources": [{"title": "news", "url": "https://news.test"}, {"title": "h", "url": "https://thehumanoid.ai/a"}], "queries": []}


def test_the_investor_agent_sizes_investors_from_the_sectors_rounds_adding_them_up_itself():
    extracted = {"sector": "humanoid robotics.", "rounds": [
        {"company": "Figure", "date": "September 2025", "amount": "$1 billion", "lead_investors": ["Parkway Venture Capital"],
         "investors": ["NVIDIA", "Intel Capital"], "citations": [1]},
        {"company": "Apptronik", "date": "February 2025", "amount": "$350 million", "lead_investors": ["B Capital"],
         "investors": ["Google", "Sequoia"], "citations": [1]},                                  # Sequoia never in the research
        {"company": "Humanoid", "date": "July 2026", "amount": "$152 million", "lead_investors": ["Prime Movers Lab"],
         "investors": ["NVIDIA", "Bosch"], "citations": [2]},
        {"company": "Unitree", "date": "2025", "amount": "not disclosed", "investors": ["Tencent"], "citations": [1]},  # no amount
        {"company": "Figure", "date": "September 2025", "amount": "$1 billion", "investors": ["NVIDIA"], "citations": [1]},  # a repeat
        {"company": "1X", "date": "2025", "amount": "$100 million", "investors": ["EQT"], "citations": []},                  # uncited
    ]}
    llm = model(IND_WEB, extracted)
    out = L.investor_industry_details("Humanoid", ["Prime Movers Lab", "Bosch"],
                                      niche="AI-powered industrial humanoid robots for factory automation", llm=llm)
    prompt = llm.web_answer.call_args_list[0].args[0]
    assert "Decide the broader sector" in prompt and "largest funding rounds" in prompt and "Prime Movers Lab; Bosch" in prompt
    assert out["sector"] == "humanoid robotics"
    rows = {r["name"]: r for r in out["investors"]}
    # NVIDIA's total is Figure's round plus Humanoid's, converted and added up here — not a model's figure.
    assert rows["NVIDIA"]["total_eur"] == pytest.approx((1e9 + 152e6) * 0.86)
    assert rows["NVIDIA"]["deals"] == "2 rounds" and rows["NVIDIA"]["backs_company"] is True     # it joined Humanoid's round
    assert [x["company"] for x in rows["NVIDIA"]["rounds"]] == ["Figure", "Humanoid"]
    assert rows["Prime Movers Lab"]["backs_company"] and rows["Prime Movers Lab"]["rounds"][0]["lead"] is True
    assert rows["Google"]["backs_company"] is False and "Sequoia" not in rows and "Tencent" not in rows and "EQT" not in rows
    assert [r["name"] for r in out["investors"]][:3] == ["NVIDIA", "Parkway Venture Capital", "Intel Capital"]
    # In the rounds' own currency, so the total reads like the rounds it adds up ($1B, not €860M).
    assert rows["Parkway Venture Capital"]["total"] == "$1B" and rows["Parkway Venture Capital"]["as_of"] == "2025"
    assert rows["NVIDIA"]["total"] == "$1.15B"


def test_the_investor_survey_runs_even_when_the_profile_names_no_investor():
    out = L.investor_industry_details("Humanoid", [], niche="robotics", llm=model(IND_WEB, {"investors": []}))
    assert out["provider"] == "web"


def test_the_customer_agent_with_no_customers_says_so_without_searching():
    llm = model(IND_WEB, {})
    out = L.customer_details("Humanoid", [], llm=llm)
    assert out["provider"] == "none" and "no customers" in out["note"]
    llm.web_answer.assert_not_called()


def test_the_customer_agent_says_what_each_customer_is_and_does_with_the_startup_with_a_source():
    text = "Schaeffler is a German automotive supplier [1]. It signed a deployment agreement with Humanoid in 2026 [1]."
    web = {"text": text, "sources": [{"title": "r", "url": "https://reuters.test"}], "queries": []}
    extracted = {"customers": [
        {"name": "Schaeffler", "about": "A German automotive and industrial supplier.", "relationship":
         "Signed a deployment agreement for up to 2,000 robots.", "kind": "Deployment", "status": "signed",
         "date": "2026", "citations": [1]},
        {"name": "Bosch", "about": "An engineering group.", "relationship": "Pilot.", "kind": "pilot", "citations": []},  # uncited
        {"name": "Siemens", "about": "x", "relationship": "y", "citations": [1]},                                     # not listed
    ]}
    out = L.customer_details("Humanoid", ["Schaeffler", "Bosch"], llm=model(web, extracted))
    [row] = out["customers"]
    assert row["name"] == "Schaeffler" and row["kind"] == "deployment" and row["date"] == "2026"
    assert row["relationship"].startswith("Signed a deployment agreement")
    assert [s["url"] for s in row["sources"]] == ["https://reuters.test"]


def test_the_agents_read_their_names_off_the_profile(monkeypatch, temp_db, poll):
    from api import main, store
    run_id = store.save_run({"company": "Agents GmbH", "found": True, "profile": {}, "trend": {"niche": "humanoid robotics"},
                             "deep_profile": {"commercial": {"investors": [{"name": "Prime Movers Lab"}]},
                                              "reference_customers": ["Schaeffler"]}})
    store.save_enrichment("Agents GmbH", "funding", {"provider": "web", "rounds": [
        {"lead_investors": ["prime movers lab"], "investors": ["Bosch"], "sources": [{"url": "https://r"}]}], "investors": []})
    seen = {}
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(L, "lookup", lambda spec, company, **kw: seen.update({spec["name"]: kw}) or {"provider": "web", "investors": [], "customers": []})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    poll(client, f"/api/runs/{run_id}/lookup/investor_industry", headers)
    poll(client, f"/api/runs/{run_id}/lookup/customers", headers)
    assert seen["investor_industry"]["names"] == ["Prime Movers Lab", "Bosch"]       # once each, the profile's spelling first
    assert seen["investor_industry"]["niche"] == "humanoid robotics"
    assert seen["customers"]["names"] == ["Schaeffler"]


def test_a_long_description_is_cut_at_a_word_and_says_so():
    long = "Humanoid announced a binding, phased deployment and supply agreement " * 10
    cut = L._prose(long)
    assert len(cut) <= L._PROSE_MAX + 1 and cut.endswith("…") and not cut[:-1].endswith(" ")
    assert long.startswith(cut[:-1])
    assert L._prose("not reported") == ""


def test_the_companys_own_rounds_join_the_survey_so_its_backers_are_on_the_map():
    """The search for the sector's biggest rounds skipped Humanoid's own $152M round, and none of its
    backers appeared. The funding lookup already holds it, cleaned and cited."""
    extracted = {"sector": "humanoid robotics", "rounds": [
        {"company": "Figure", "date": "September 2025", "amount": "$1 billion", "lead_investors": ["Parkway Venture Capital"],
         "investors": ["NVIDIA"], "citations": [1]}]}
    own = [{"date": "July 2026", "stage": "Series A", "amount": "$152 million", "lead_investors": ["Prime Movers Lab"],
            "investors": ["Bosch"], "sources": [{"title": "h", "url": "https://thehumanoid.ai/a"}]},
           {"date": "2024", "amount": "not disclosed", "investors": ["Seed Fund"], "sources": [{"url": "https://x"}]}]   # no amount
    out = L.investor_industry_details("Humanoid", ["Prime Movers Lab"], own_rounds=own, niche="robotics", llm=model(IND_WEB, extracted))
    rows = {r["name"]: r for r in out["investors"]}
    assert rows["Prime Movers Lab"]["backs_company"] and rows["Bosch"]["backs_company"]
    assert rows["Bosch"]["rounds"] == [{"company": "Humanoid", "amount": "$152 million", "date": "July 2026", "lead": False,
                                         "sources": [{"title": "h", "url": "https://thehumanoid.ai/a"}]}]
    assert rows["Bosch"]["total"] == "$152M"
    assert "Seed Fund" not in rows and rows["NVIDIA"]["backs_company"] is False


def test_a_round_in_yuan_is_converted_as_yuan():
    from core.text import parse_money
    assert parse_money("2.5 billion yuan")["currency"] == "CNY"
    assert L._eur("2.5 billion yuan") == pytest.approx(2.5e9 * 0.12)


def test_the_companys_own_backers_stay_on_the_map_however_small_their_rounds():
    rounds = [{"company": f"Big{i}", "date": "2025", "amount": "$1 billion", "eur": 1e9 - i, "lead_investors": [f"Fund{i}"],
               "investors": [], "sources": [{"url": "https://x"}]} for i in range(20)]
    rounds.append({"company": "Humanoid", "date": "2026", "amount": "$1 million", "eur": 1e6, "lead_investors": ["Tiny Angel"],
                   "investors": [], "sources": [{"url": "https://h"}]})
    out = L._aggregate(rounds, {}, "Humanoid")
    assert len(out) == L._INVESTOR_MAX and out[-1]["name"] == "Tiny Angel" and out[-1]["backs_company"]


def test_and_others_is_not_an_investor():
    rounds = [{"company": "Figure", "date": "2025", "amount": "$1 billion", "eur": 8.6e8, "lead_investors": ["Parkway"],
               "investors": ["NVIDIA", "and others", "Existing investors", "undisclosed"], "sources": [{"url": "https://x"}]}]
    assert [r["name"] for r in L._aggregate(rounds, {}, "Humanoid")] == ["Parkway", "NVIDIA"]


def test_a_total_across_currencies_is_converted_and_says_so():
    rounds = [{"company": "NEURA", "date": "2026", "amount": "$1 billion", "eur": 8.6e8, "lead_investors": ["Bosch"], "investors": [],
               "sources": [{"url": "https://n"}]},
              {"company": "Galbot", "date": "2026", "amount": "2.5 billion yuan", "eur": 3e8, "lead_investors": ["Bosch"], "investors": [],
               "sources": [{"url": "https://g"}]}]
    [bosch] = L._aggregate(rounds, {}, "Humanoid")
    assert bosch["total"].startswith("≈$") and bosch["total_eur"] == pytest.approx(1.16e9)


def test_the_ecosystem_agent_says_what_each_programme_and_partner_is_and_does_with_the_startup():
    text = "Plug and Play runs the STARTUP AUTOBAHN innovation platform [1]. Humanoid joined its 2026 cohort [1]."
    web = {"text": text, "sources": [{"title": "pnp", "url": "https://pnp.test"}], "queries": []}
    extracted = {"relations": [
        {"name": "STARTUP AUTOBAHN powered by Plug and Play", "about": "An open-innovation platform run by Plug and Play.",
         "relationship": "Humanoid joined its 2026 cohort.", "date": "2026", "citations": [1]},
        {"name": "SAP", "about": "A software company.", "relationship": "Partner.", "citations": []},          # uncited
        {"name": "Microsoft", "about": "x", "relationship": "y", "citations": [1]},                            # not listed
    ]}
    llm = model(web, extracted)
    out = L.relation_details("Humanoid", ["STARTUP AUTOBAHN powered by Plug and Play", "SAP"], llm=llm)
    [row] = out["relations"]
    assert row["name"] == "STARTUP AUTOBAHN powered by Plug and Play" and row["date"] == "2026"
    assert row["relationship"] == "Humanoid joined its 2026 cohort." and [s["url"] for s in row["sources"]] == ["https://pnp.test"]
    assert "STARTUP AUTOBAHN powered by Plug and Play; SAP" in llm.web_answer.call_args.args[0]
    assert L.relation_details("Humanoid", [], llm=model(web, extracted))["provider"] == "none"


def test_the_second_pass_fills_in_each_big_investors_own_rounds_without_counting_one_twice():
    """The survey samples the dozen largest rounds, so NVIDIA showed only the three of its rounds that
    made the cut. The second pass asks for the top investors' rounds by name; a round both passes
    found ("over $1 billion" / "$1B+", same month) is kept once, with the investors either named."""
    survey_text = ("SECTOR: humanoid robotics\nFigure, September 2025, over $1 billion, led by Parkway with NVIDIA [1].\n"
                   "Humanoid, July 2026, $152 million, led by Prime Movers Lab with Bosch [1].")
    deep_text = ("NVIDIA: Figure, Series C, Sep 2025, $1B+, led by Parkway with NVIDIA and Brookfield [1]. "
                 "Agility Robotics, Series C, April 2025, $400 million, led by SoftBank with NVIDIA [1]. "
                 "Field AI, Series A, August 2025, $314 million, NVIDIA [1].")
    src = [{"title": "news", "url": "https://news.test"}]
    survey = {"sector": "humanoid robotics", "rounds": [
        {"company": "Figure", "date": "September 2025", "amount": "over $1 billion", "lead_investors": ["Parkway"],
         "investors": ["NVIDIA"], "citations": [1]},
        {"company": "Humanoid", "date": "July 2026", "amount": "$152 million", "lead_investors": ["Prime Movers Lab"],
         "investors": ["Bosch"], "citations": [1]}]}
    deep = {"rounds": [
        {"company": "Figure", "round": "Series C", "date": "Sep 2025", "amount": "$1B+", "lead_investors": ["Parkway"],
         "investors": ["NVIDIA", "Brookfield"], "citations": [1]},
        {"company": "Agility Robotics", "round": "Series C", "date": "April 2025", "amount": "$400 million",
         "lead_investors": ["SoftBank"], "investors": ["NVIDIA"], "citations": [1]},
        {"company": "Field AI", "round": "Series A", "date": "August 2025", "amount": "$314 million", "investors": ["NVIDIA"],
         "citations": []}]}                                                                          # uncited: dropped
    llm = Mock(available=True, parse_json=LLMClient.parse_json)
    llm.web_answer.side_effect = [{"text": survey_text, "sources": src, "queries": []},
                                  {"text": deep_text, "sources": src, "queries": []}]
    llm.complete.side_effect = [json.dumps(survey), json.dumps(deep)]
    out = L.investor_industry_details("Humanoid", ["Prime Movers Lab", "Bosch"], niche="industrial humanoids", llm=llm)
    second = llm.web_answer.call_args_list[1].args[0]
    assert "humanoid robotics" in second and "NVIDIA" in second and "Parkway" in second       # by name, in the survey's sector
    rows = {r["name"]: r for r in out["investors"]}
    assert [x["company"] for x in rows["NVIDIA"]["rounds"]] == ["Figure", "Agility Robotics"]
    assert rows["NVIDIA"]["deals"] == "2 rounds" and rows["NVIDIA"]["total"] == "$1.4B"
    assert "Brookfield" in rows and rows["Brookfield"]["rounds"][0]["company"] == "Figure"       # named by the second report
    assert len(out["rounds"]) == 3 and out["rounds"][0]["round"] == "Series C"
    assert rows["Bosch"]["backs_company"] is True


def test_the_survey_stands_when_the_second_pass_finds_nothing():
    llm = model(IND_WEB, {"sector": "humanoid robotics", "rounds": [
        {"company": "Figure", "date": "September 2025", "amount": "$1 billion", "lead_investors": ["Parkway Venture Capital"],
         "investors": ["NVIDIA"], "citations": [1]}]})
    llm.web_answer.side_effect = [IND_WEB, None]
    out = L.investor_industry_details("Humanoid", [], niche="robotics", llm=llm)
    assert out["provider"] == "web" and out["investors"][0]["name"] in ("Parkway Venture Capital", "NVIDIA")



def test_a_programme_found_after_the_first_research_is_researched_on_its_own(monkeypatch, temp_db, poll):
    """A stored answer was served whole, so a programme the team search added later never got its
    detail. Now the stored answer is served only while it covers every listed name; otherwise just
    the new ones are researched and merged in — a name researched and not found is not asked again."""
    from api import main, store
    run_id = store.save_run({"company": "Prog GmbH", "found": True, "profile": {},
                             "deep_profile": {"programs": [{"name": "STARTUP AUTOBAHN"}], "partners": [{"name": "SAP"}]}})
    store.save_enrichment("Prog GmbH", "relations", {"provider": "web", "names": ["STARTUP AUTOBAHN", "SAP"], "sources": [],
                          "relations": [{"name": "STARTUP AUTOBAHN", "about": "An accelerator.", "relationship": "Cohort 2026.",
                                         "date": "", "sources": [{"title": "a", "url": "https://a.test"}]}]})
    asked = []
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(L, "lookup", lambda spec, company, **kw: asked.append(kw["names"]) or {
        "provider": "web", "sources": [{"title": "b", "url": "https://b.test"}],
        "relations": [{"name": n, "about": "An award.", "relationship": "Won it.", "date": "2025",
                       "sources": [{"title": "b", "url": "https://b.test"}]} for n in kw["names"]]})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    poll(client, f"/api/runs/{run_id}/lookup/relations", headers)
    assert asked == []                                              # SAP was researched (and not found): nothing new
    store.save_enrichment("Prog GmbH", "team", {"provider": "web", "programs": [{"name": "STARTUP AUTOBAHN"}, {"name": "Inc. Best in Business"}],
                                                "partners": [{"name": "SAP"}]})
    out = poll(client, f"/api/runs/{run_id}/lookup/relations", headers).json()
    assert asked == [["Inc. Best in Business"]]                     # only the new one
    assert [r["name"] for r in out["relations"]] == ["STARTUP AUTOBAHN", "Inc. Best in Business"]
    assert "inc. best in business" in store.latest_enrichment("Prog GmbH", "relations")["names"]


def test_a_name_researched_and_not_found_is_asked_again_once_the_answer_is_a_day_old():
    """It used to be covered for good, so a programme the agent once came back empty on showed an
    empty detail for ever. For a day it is covered (no re-asking on every open); after that it is
    asked about again. A name the answer has a row for stays covered."""
    from datetime import datetime, timedelta, timezone
    from api import main
    stored = {"names": ["startup autobahn", "sap"], "relations": [{"name": "STARTUP AUTOBAHN"}]}
    fresh = datetime.now(timezone.utc).isoformat(timespec="seconds")
    old = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat(timespec="seconds")
    assert main._researched({**stored, "stored_at": fresh}, "relations") == {"startup autobahn", "sap"}
    assert main._researched({**stored, "stored_at": old}, "relations") == {"startup autobahn"}
    assert main._researched(stored, "relations") == {"startup autobahn", "sap"}      # an answer not yet stored
