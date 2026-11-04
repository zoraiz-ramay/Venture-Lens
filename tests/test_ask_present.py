"""Presenting an answer: the agent trace, views built in code with the ids behind every bar, an
analyst whose sentences survive only with computed numbers, narrowing without a model, and the
market verifier keeping only sourced relationships.

The model, Tracxn and the web are faked; fixtures come from tests/test_ask.py.
"""
from __future__ import annotations

import json

import pytest

from core import ask, ask_present, profile
from tests.test_ask import (OFFLINE, XCELERATOR, FakeLLM, FakeTracxn, _run, applications,  # noqa: F401
                            records)

PLAN = {"intent": "count", "topic": "quantum", "topic_terms": ["quantum"], "filters": {}, "relationships": [],
        "relationship_match": "any", "method": "offline", "ms": 12, "restated": "Startups working on quantum"}
MARKET = {"companies": [{"name": "PsiQuantum", "website": "https://psiquantum.com", "description": "Photonic."},
                        {"name": "IonQ", "website": "https://ionq.com", "description": "Trapped ions."},
                        {"name": "Rigetti", "website": "https://rigetti.com", "description": "Superconducting."}],
          "total": 312, "tool": "search", "arguments": {}, "unmapped": ["countries"]}


def _answer(applications, llm=OFFLINE, plan=PLAN, tracxn=None, runs=(), **kw):
    return ask.answer_question("How many startups work in quantum?", plan, llm=llm, applications=applications,
                               xcelerator=XCELERATOR, run_results=list(runs), tracxn=tracxn, **kw)


def _views(result):
    return {v["id"]: v for v in result["views"]}


# ----------------------------------------------------------------- the agent trace
def test_every_agent_is_traced_and_emitted_as_it_lands(applications):
    emitted = []
    result = _answer(applications, on_partial=lambda section, data: emitted.append((section, data)))
    agents = {a["role"]: a for a in result["agents"]}
    assert [a["role"] for a in result["agents"]] == ["interpreter", "siemens_records", "market", "analyst"]
    assert agents["interpreter"]["ms"] == 12 and agents["interpreter"]["label"] == "Understood the question"
    assert agents["market"]["status"] == "skipped"                      # Tracxn not connected
    assert agents["siemens_records"]["status"] == "done" and "3 counted" in agents["siemens_records"]["summary"]
    traces = [d["agents"] for s, d in emitted if s == "agents"]
    assert len(traces) == 4 and [len(t) for t in traces][-1] == 4
    assert traces[0][0]["role"] == "interpreter"


# ----------------------------------------------------------------- views
def test_views_are_built_in_code_with_ids_behind_every_bar(applications):
    result = _answer(applications, tracxn=FakeTracxn(MARKET),
                     runs=[_run(siemens_engagements=[{"unit": "Siemens", "type": "customer",
                                                      "source_url": "https://q.ant.com/c"}])])
    views = result["views"]
    assert views[0]["id"] == "headline" and views[-1]["id"] == "records"
    assert len(views) <= 5
    full = ask_present.build_views(result)
    for view in full:
        for bar in view.get("data") or []:
            if view["type"] in ("bar", "column"):
                assert bar["value"] == len(bar["ids"])
            if view["type"] == "stacked_bar":
                assert sum(bar["values"].values()) == len(bar["ids"])
    built = {v["id"]: v for v in full}
    stat = built["headline"]
    assert stat["value"] == 3 and stat["secondary"]["value"] == 312 and stat["secondary"]["scope"] == "unfiltered"
    compare = built["siemens_vs_market"]
    assert [d["value"] for d in compare["data"]] == [3, 312] and compare["scope"] == "unfiltered"
    founded = [d["label"] for d in built["by_founded"]["data"]]
    assert founded == ["2010–2014", "2015–2019", "Unknown"]               # chronological, not by size
    customer = next(b for b in built["relationship_by_level"]["data"] if b["label"] == "Siemens is a customer")
    # Q.ANT's sourced customer link outranks its self-reported one: it is in the bar once.
    assert customer["values"] == {"sourced": 1} and customer["ids"] == ["rec:q-ant"]
    assert customer["segment_ids"]["sourced"] == ["rec:q-ant"]


def test_a_view_without_data_is_not_built(applications):
    plan = {**PLAN, "topic": "", "topic_terms": []}
    unplaced = [r for r in ask.records_from_sources(applications, XCELERATOR, []) if r["name"] == "Flowstate"]
    result = _answer(applications, plan=plan, records=unplaced)
    ids = [v["id"] for v in ask_present.build_views(result)]
    assert "by_country" not in ids and "by_founded" not in ids          # Flowstate states neither
    assert "siemens_vs_market" not in ids                                # no market total
    assert ids[0] == "headline" and ids[-1] == "records"


# ----------------------------------------------------------------- the analyst
def _analyst(reply):
    return FakeLLM(lambda prompt: json.dumps(reply) if prompt.startswith("You present") else "")


def test_a_sentence_with_a_number_nobody_computed_is_dropped(applications):
    reply = {"order": ["pie", "by_country", "relationship_by_level"],
             "titles": {"by_country": "Countries", "by_founded": "Top 5 years", "pie": "x"},
             "narrative": "Siemens' records hold 3 quantum startups, none core. About 40 more are on the way. "
                          "One is in Germany (1)."}
    result = _answer(applications, llm=_analyst(reply))
    narrative = result["narrative"]
    assert narrative["method"] == "llm" and narrative["dropped"] == 1
    assert "40" not in narrative["text"] and narrative["text"].startswith("Siemens' records hold 3")
    views = _views(result)
    assert [v["id"] for v in result["views"]][:3] == ["headline", "by_country", "relationship_by_level"]
    assert views["by_country"]["title"] == "Countries"
    assert "pie" not in views and result["agents"][-1]["status"] == "done"


def test_when_every_sentence_is_dropped_the_template_speaks(applications):
    result = _answer(applications, llm=_analyst({"order": [], "narrative": "There are 99 of them. And 7 more."}))
    assert result["narrative"]["method"] == "template" and result["narrative"]["dropped"] == 2
    assert result["narrative"]["text"].startswith("Siemens' records hold 3 quantum startups")


def test_offline_the_narrative_is_templated_from_the_figures(applications):
    result = _answer(applications, tracxn=FakeTracxn(MARKET))
    text = result["narrative"]["text"]
    assert result["narrative"]["method"] == "template"
    assert "Tracxn counts 312 in the whole market, not filtered by country." in text
    assert len(text.split()) <= ask_present.NARRATIVE_WORDS


def test_narrowing_recomputes_views_and_narrative_and_keeps_the_trace(applications):
    result = _answer(applications)
    narrowed = ask.narrow(result, filters={"countries": ["Germany"]})
    assert _views(narrowed)["headline"]["value"] == 1
    assert narrowed["narrative"]["text"].startswith("Siemens' records hold 1 quantum startup")
    assert narrowed["agents"] == result["agents"]
    restored = ask.narrow(narrowed)
    assert restored["views"] == result["views"] and restored["narrative"] == result["narrative"]


# ----------------------------------------------------------------- the verifier
@pytest.fixture
def web(monkeypatch):
    searched = []
    engagements = {
        "PsiQuantum": [{"unit": "Siemens Digital Industries", "type": "pilot", "year": "2024",
                        "source_url": "https://psiquantum.com/news/siemens"},
                       {"unit": "Siemens", "type": "customer", "source_url": ""},          # unsourced: dropped
                       {"unit": "Siemens Healthineers", "type": "customer", "source_url": "https://x.com/h"}],
        "IonQ": [],
    }

    def search(name):
        searched.append(name)
        if name == "Rigetti":
            raise TimeoutError("search failed")
        return {"q": [{"title": name, "body": "...", "href": "https://example.com"}]}

    monkeypatch.setattr(profile, "_search_siemens", search)
    monkeypatch.setattr(profile, "_siemens_relationship",
                        lambda prof, company, row, results: engagements[row["company_name"]])
    return searched


def test_the_verifier_keeps_only_sourced_relationships_and_leaves_the_count(applications, web):
    result = _answer(applications, tracxn=FakeTracxn(MARKET))
    checked = ask_present.verify_market(result, ids=["mkt:psiquantum", "mkt:ionq", "mkt:rigetti", "mkt:not-ours"])
    assert sorted(web) == ["IonQ", "PsiQuantum", "Rigetti"]
    companies = {c["id"]: c for c in checked["market"]["companies"]}
    rels = companies["mkt:psiquantum"]["relationships"]
    assert [(r["kind"], r["level"], r["url"]) for r in rels] == \
        [("siemens_engagement", "sourced", "https://psiquantum.com/news/siemens")]
    assert rels[0]["detail"] == "Siemens Digital Industries: pilot (2024)"
    assert "verified_at" not in companies["mkt:rigetti"]                 # a failed search is not a verdict
    assert checked["market"]["verified"]["checked"] == 2
    assert checked["market"]["verified"]["with_relationship"] == 1
    assert checked["market"]["verified"]["failed"] == 1
    assert checked["siemens"] == result["siemens"]                       # Siemens' records are not touched
    assert checked["headline"].endswith("Checked on the web: 1 of 2 market startups linked to Siemens")
    stat = _views(checked)["headline"]
    assert stat["value"] == result["siemens"]["total"]
    assert stat["checked"] == {"label": "Market startups checked with a Siemens relationship", "value": 1, "of": 2,
                               "ids": ["mkt:psiquantum"]}
    assert checked["narrative"]["text"].endswith("Of 2 market startups checked on the web, 1 have a sourced "
                                                 "Siemens relationship.")
    assert checked["agents"][-1]["role"] == "verifier" and "1 could not be checked" in checked["agents"][-1]["summary"]


def test_the_verifier_respects_its_limit_and_ignores_foreign_ids(applications, web):
    result = _answer(applications, tracxn=FakeTracxn(MARKET))
    ask_present.verify_market(result, limit=1)
    assert web == ["PsiQuantum"]
    untouched = ask_present.verify_market(result, ids=["mkt:not-ours"])
    assert "verified" not in untouched["market"] and untouched["agents"][-1]["status"] == "skipped"


def test_answer_facts_carry_a_verified_relationship_with_its_source(applications, web):
    checked = ask_present.verify_market(_answer(applications, tracxn=FakeTracxn(MARKET)), ids=["mkt:psiquantum"])
    facts = ask.answer_facts(checked, ids=["mkt:psiquantum"])
    assert any(f["url"] == "https://psiquantum.com/news/siemens" and "Works with Siemens (sourced)" in f["text"]
               for f in facts)
