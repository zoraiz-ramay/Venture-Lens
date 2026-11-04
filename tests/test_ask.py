"""Ask about startups: closed-enum planning, one record per company, evidence-levelled Siemens
relationships, counts that only a verbatim quote can enter, filters in code, and Tracxn's figure
shown only as Tracxn gave it.

The model and Tracxn are faked; the catalogs are small and in memory.
"""
from __future__ import annotations

import json
import re

import pandas as pd
import pytest

from core import ask, catalogs, tool_search
from core.llm import EMBEDDING_DIMS
from core.tracxn import TracxnError


class FakeLLM:
    """Answers each completion with ``respond(prompt)``; embeds by a single concept when asked to."""
    last_error = ""

    def __init__(self, respond=None, available=True, embeds=False):
        self.respond = respond or (lambda prompt: "")
        self.available = available
        self.embeds = embeds
        self.prompts: list[str] = []

    def embedding_model(self):
        return "fake-embedding" if self.embeds else ""

    def embed(self, texts, dims=EMBEDDING_DIMS, cache=True):
        def vector(t):
            v = [0.0] * EMBEDDING_DIMS
            v[0] = float(sum(w in t.lower() for w in ("quantum", "qubit", "photonic")))
            v[1] = 0.01
            return v
        return [vector(t) for t in texts] if self.embeds else None

    def complete(self, prompt, **kw):
        self.prompts.append(prompt)
        return self.respond(prompt)


OFFLINE = FakeLLM(available=False)


def _apps_df():
    return pd.DataFrame([
        {"startup_id": 1, "company_name": "Q.ANT", "website": "https://q.ant.com", "status": "rejected",
         "contact_email": "ceo@qant.example", "Referral": "Referred by Jane Roe",
         "short_description": "Q.ANT builds photonic quantum computing chips.",
         "Your pitch": "Our photonic processors run AI workloads at low energy.",
         "Development stage of your solution": "Early market stage (you are selling an early version)",
         "What type of partnership are you seeking for?": "Collaborate: Venture Clienting",
         "Reference customers": "Siemens Mobility runs a pilot with us. Others are confidential.",
         "hq": "Stuttgart, DEU", "founded_year": 2018.0, "employees_count": 120.0},
        {"startup_id": 2, "company_name": "Imaging Co", "website": "https://imaging.example",
         "short_description": "Medical imaging analytics.",
         "Your pitch": "We work with Siemens Healthineers on imaging. Quantum sensors are on our roadmap.",
         "Reference customers": "Siemens Healthineers",
         "Development stage of your solution": "Prototype stage (a working prototype of your solution does exist)",
         "What type of partnership are you seeking for?": "Connect: Ecosystem Partner",
         "hq": "Boston, USA", "founded_year": 2012.0},
        {"startup_id": 3, "company_name": "GridWise", "website": "https://gridwise.example",
         "short_description": "Battery analytics for grid storage operators.", "Your pitch": "",
         "customers": "BMW Group; Siemens", "hq": "null, null",
         "Reference customers": "We hope Siemens becomes our first customer. Target buyers: OEMs e.g. Siemens."},
        {"startup_id": 4, "company_name": "Flowstate", "website": "https://flowstate.example",
         "short_description": "Flowstate develops quantum optimisation software for logistics.", "Your pitch": ""},
    ]).fillna("")


@pytest.fixture
def applications():
    return catalogs.applications_catalog_from_df(_apps_df())


XCELERATOR = {"available": True, "entries": [
    {"name": "Q.ANT", "industries": ["Electronics"], "topics": ["Computing"], "regions": [], "motion": [],
     "description": "Photonic computing.", "url": "https://www.siemens.com/en-us/ecosystem/q-ant/"},
    {"name": "Flowstate", "industries": [], "topics": ["Quantum"], "regions": [], "motion": [],
     "description": "Flowstate develops quantum optimisation software for logistics.",
     "url": "https://www.siemens.com/en-us/ecosystem/flowstate/"}]}


def _run(**dp):
    return {"run_id": 7, "run_created_at": "2026-10-01", "company": "Q.ANT GmbH",
            "profile": {"company_name": "Q.ANT GmbH", "website": "https://www.q.ant.com", "funding": "EUR 62M"},
            "routing": {"pillar": "Collaborate"}, "deep_profile": dp}


ENGAGEMENTS = [
    {"unit": "Siemens Digital Industries", "type": "pilot", "source_url": "https://q.ant.com/news/siemens"},
    {"unit": "Siemens", "type": "partner", "source_url": ""},                         # no source: not a relationship
    {"unit": "Siemens Healthineers", "type": "customer", "source_url": "https://q.ant.com/hc"},
]
PROGRAMS = [{"name": "Siemens Xcelerator Startup Program", "source_url": "https://q.ant.com/x"},
            {"name": "Siemens next47 Cohort", "source_url": ""}]


@pytest.fixture
def records(applications):
    return ask.records_from_sources(applications, XCELERATOR,
                                    [_run(siemens_engagements=ENGAGEMENTS, programs=PROGRAMS)])


def _by_name(records, name):
    return next(r for r in records if r["name"] == name)


# ----------------------------------------------------------------- planning
def test_a_plain_problem_statement_skips_the_planner_and_a_question_does_not():
    assert ask.quick_intent("We need to predict failures on legacy PLC lines") == "find"
    assert ask.quick_intent("How many startups work in quantum?") is None
    assert ask.quick_intent("List quantum startups in Germany") is None
    assert ask.quick_intent("Q.ANT") is None


def test_the_offline_planner_reads_intent_filters_and_relationships():
    plan = ask.plan_question("How many quantum computing startups in Germany founded after 2018 "
                             "collaborate with Siemens?", OFFLINE)
    assert plan["intent"] == "count" and plan["method"] == "offline"
    assert plan["topic_terms"] == ["quantum", "computing"]
    assert plan["filters"]["countries"] == ["Germany"] and plan["filters"]["founded_from"] == 2019
    assert "siemens_engagement" in plan["relationships"]

    listed = ask.plan_question("List startups that applied for Collaborate", OFFLINE)
    assert listed["intent"] == "list" and listed["filters"]["partnership"] == ["collaborate"]
    lookup = ask.plan_question("How much has Q.ANT raised?", OFFLINE)
    assert lookup["intent"] == "lookup" and lookup["company"] == "Q.ANT" and lookup["topic"] == ""


def test_the_planner_keeps_only_values_its_closed_enums_know():
    reply = {"intent": "rank", "topic": "quantum computing", "topic_terms": ["Quantum", "qubit", 7],
             "filters": {"countries": ["Germany"], "stages": ["early market", "series_a"],
                         "partnership": ["Collaborate", "venture"], "founded_from": "2018", "founded_to": 3000,
                         "min_employees": True},
             "relationships": ["siemens_engagement", "friendship"], "unsupported": ["Series A"], "restated": "x"}
    plan = ask.plan_question("How many quantum startups?", FakeLLM(lambda p: json.dumps(reply)))
    assert plan["intent"] == "count"                      # unknown intent -> what the question's words say
    assert plan["filters"]["stages"] == ["early_market"]
    assert plan["filters"]["partnership"] == ["collaborate"]
    assert plan["filters"]["founded_from"] == 2018 and plan["filters"]["founded_to"] is None
    assert plan["filters"]["min_employees"] is None
    assert plan["relationships"] == ["siemens_engagement"]
    assert plan["topic_terms"] == ["quantum", "qubit", "7"] and plan["method"] == "llm"

    assert ask.plan_question("How many quantum startups?", FakeLLM(lambda p: "not json"))["method"] == "offline"
    every = ask.plan_question("x y z", FakeLLM(lambda p: json.dumps({"relationships": ["any"]})))
    assert set(every["relationships"]) == set(ask.RELATIONSHIP_KINDS) - {"applied"}


# The user's own example and paraphrases of it: "collaboration" is three kinds of evidence, "customer"
# one, and either is enough.
EXAMPLE = "how many startups in quantum have Siemens in collaboration or Siemens as customer"
PARAPHRASES = [EXAMPLE,
               "How many quantum startups collaborate with Siemens or have Siemens as a customer?",
               "Number of quantum computing companies that work with Siemens or sell to Siemens",
               "Which quantum startups partner with Siemens or count Siemens as a client?",
               "quantum startups with Siemens as customer or partner"]
COLLABORATION_OR_CUSTOMER = {"siemens_engagement", "siemens_programme", "xcelerator_partner", "siemens_customer"}


@pytest.mark.parametrize("question", PARAPHRASES)
def test_collaboration_or_customer_plans_the_same_offline(question):
    plan = ask.plan_question(question, OFFLINE)
    assert plan["topic_terms"][0] == "quantum"
    assert set(plan["relationships"]) == COLLABORATION_OR_CUSTOMER
    assert plan["relationship_match"] == "any"
    understanding = plan["understanding"]
    assert any(a.startswith("“Collaboration” read as") for a in understanding["assumptions"])
    assert [a["id"] for a in understanding["ambiguities"]] == ["count_applications"]
    assert isinstance(plan["ms"], int)


def test_the_example_plans_exactly_offline():
    plan = ask.plan_question(EXAMPLE, OFFLINE)
    assert plan["intent"] == "count" and plan["topic"] == "quantum" and plan["topic_terms"] == ["quantum"]
    assert plan["relationships"] == ["xcelerator_partner", "siemens_programme", "siemens_customer",
                                     "siemens_engagement"]


@pytest.mark.parametrize("question", PARAPHRASES)
def test_the_models_plan_is_completed_by_the_everyday_word_reading(question):
    # A model that read "collaboration" as a pilot alone, slipped in "applied", and gave a match the
    # enum does not know: the code's reading restores the kinds and drops the rest.
    reply = {"intent": "count", "topic": "quantum computing", "topic_terms": ["quantum", "qubit"],
             "relationships": ["siemens_engagement", "applied"], "relationship_match": "either",
             "assumptions": ["Quantum read as quantum computing and sensing."],
             "ambiguities": [{"id": "Sensing?", "question": "Include quantum sensing?", "options": ["Yes", "No"]},
                             {"question": "bad", "options": ["only one"]}]}
    plan = ask.plan_question(question, FakeLLM(lambda p: json.dumps(reply)))
    assert plan["method"] == "llm" and plan["topic"] == "quantum computing"
    assert set(plan["relationships"]) == COLLABORATION_OR_CUSTOMER
    assert plan["relationship_match"] == "any"
    understanding = plan["understanding"]
    assert "Quantum read as quantum computing and sensing." in understanding["assumptions"]
    assert [a["id"] for a in understanding["ambiguities"]] == ["count_applications", "sensing"]


def test_relationship_words_count_only_beside_siemens():
    assert ask.plan_question("List startups that applied for Collaborate", OFFLINE)["relationships"] == ["applied"]
    plan = ask.plan_question("startups that collaborate with BMW and have Siemens as customer", OFFLINE)
    assert plan["relationships"] == ["siemens_customer"]
    anything = ask.plan_question("quantum startups with any relationship with Siemens", OFFLINE)
    assert set(anything["relationships"]) == set(ask.RELATIONSHIP_KINDS) - {"applied"}
    assert anything["understanding"]["ambiguities"][0]["question"] == \
        "Count an application to Siemens as a relationship?"
    applied = ask.plan_question("quantum startups that applied to Siemens or collaborate with Siemens", OFFLINE)
    assert "applied" in applied["relationships"] and applied["understanding"]["ambiguities"] == []


def test_both_requires_one_link_from_each_group(records):
    plan = ask.plan_question("quantum startups that both partner with Siemens and have Siemens as a customer",
                             OFFLINE)
    assert plan["relationship_match"] == "all"
    kept = ask.apply_filters(records, {}, plan["relationships"], plan["relationship_match"],
                             plan["relationship_groups"])
    # Q.ANT has a sourced engagement and is a customer; Flowstate is an Xcelerator partner only.
    assert [r["name"] for r in kept] == ["Q.ANT"]
    either = ask.apply_filters(records, {}, plan["relationships"], "any", plan["relationship_groups"])
    assert {r["name"] for r in either} == {"Q.ANT", "Flowstate", "GridWise"}


# ----------------------------------------------------------------- records
def test_one_record_per_company_across_applications_evaluations_and_xcelerator(records):
    qant = [r for r in records if r["name"] == "Q.ANT"]
    assert len(qant) == 1
    q = qant[0]
    assert q["sources"] == ["applications", "evaluated", "xcelerator"]
    assert q["run_id"] == 7 and q["id"] == "rec:q-ant"
    assert q["description"].startswith("Q.ANT builds photonic")       # the application's own words come first
    assert q["facts"]["hq"] == {"value": "Stuttgart, DEU", "source": "glassdollar_profile"}
    assert q["facts"]["funding"]["source"] == "evaluation"            # the evaluation fills a blank


def test_relationships_carry_evidence_levels_and_need_a_source(records):
    rels = {(r["kind"], r["level"]): r for r in _by_name(records, "Q.ANT")["relationships"]}
    assert ("applied", "self_reported") in rels
    assert rels[("evaluated", "internal")]["detail"] == "Route: Collaborate"
    assert rels[("siemens_engagement", "sourced")]["url"] == "https://q.ant.com/news/siemens"
    assert rels[("siemens_programme", "sourced")]["url"] == "https://q.ant.com/x"
    assert rels[("xcelerator_partner", "siemens_record")]["url"].startswith("https://www.siemens.com")
    assert rels[("siemens_customer", "self_reported")]["detail"].endswith("Siemens Mobility runs a pilot with us.")
    sourced = [r for r in rels.values() if r["level"] == "sourced"]
    assert all(r["url"].startswith("http") for r in sourced)
    # Healthineers is not Siemens AG, and an engagement or programme without a URL is not evidence.
    assert not any("Healthineers" in r["detail"] or "next47" in r["detail"] for r in rels.values())
    assert len([r for r in rels.values() if r["kind"] == "siemens_engagement"]) == 1


def test_healthineers_is_never_a_siemens_relationship_and_the_database_level_is_kept(records):
    imaging = _by_name(records, "Imaging Co")
    assert [r["kind"] for r in imaging["relationships"]] == ["applied"]
    grid = _by_name(records, "GridWise")
    # Its application only hopes Siemens will buy; its GlassDollar profile lists Siemens as a customer.
    customers = [r for r in grid["relationships"] if r["kind"] == "siemens_customer"]
    assert [(r["level"], r["source"]) for r in customers] == [("database", "glassdollar_profile")]


def test_an_applications_status_contact_and_referral_never_reach_a_record(records):
    text = json.dumps(records)
    assert "rejected" not in text and "ceo@qant.example" not in text and "Jane Roe" not in text


def test_odd_stored_runs_contribute_what_they_can(applications):
    odd = [None, "x", {"company": ""}, {"company": "Weird", "profile": "odd", "deep_profile": [], "routing": "x",
                                         "run_id": 3},
           {"profile": {"company_name": "Recalled", "hq": "Paris, France"}, "run_id": 4,
            "deep_profile": {"hq": "Paris, France", "hq_origin": "llm", "siemens_engagements": "garbage"}}]
    records = ask.records_from_sources(applications, {}, odd)
    weird = _by_name(records, "Weird")
    assert weird["run_id"] == 3 and [r["kind"] for r in weird["relationships"]] == ["evaluated"]
    assert "hq" not in _by_name(records, "Recalled")["facts"]          # a recalled HQ does not feed a count


# ----------------------------------------------------------------- topic membership
def _judge_reply(choices):
    """A judge that answers per company name: (membership, quote)."""
    def respond(prompt):
        judged = []
        for index, name in re.findall(r"^(\d+)\. (.+?) :: ", prompt, re.M):
            if name in choices:
                membership, quote = choices[name]
                judged.append({"index": int(index), "membership": membership, "quote": quote})
        return json.dumps({"judged": judged})
    return respond


def test_only_a_verbatim_quote_puts_a_company_in_the_count(records):
    plan = {"topic": "quantum computing", "topic_terms": ["quantum"], "method": "llm"}
    llm = FakeLLM(_judge_reply({
        "Q.ANT": ("core", "builds photonic quantum computing chips"),
        "Imaging Co": ("mentions", "Quantum sensors are on our roadmap"),
        "Flowstate": ("core", "the leading quantum software vendor in Europe"),       # not in its description
    }))
    matched, info = ask.match_topic(plan, records, llm)
    assert [(r["name"], r["membership"]) for r in matched] == [("Q.ANT", "core"), ("Imaging Co", "mentions")]
    assert matched[0]["quote"] == "builds photonic quantum computing chips"
    assert info["checked"] == 3 and info["method"] == "words"


def test_offline_a_word_hit_is_a_mention_never_core(records):
    matched, info = ask.match_topic({"topic": "quantum", "topic_terms": ["quantum"], "method": "offline"},
                                    records, OFFLINE)
    assert {r["membership"] for r in matched} == {"mentions"}
    flow = _by_name(matched, "Flowstate")
    assert flow["quote"] == "Flowstate develops quantum optimisation software for logistics."
    assert info["judged_by"] == "words"


def test_a_company_found_only_by_meaning_still_needs_its_quote(tmp_path, monkeypatch):
    monkeypatch.setattr(tool_search, "APPLICATIONS_INDEX_DIR", tmp_path / "idx")
    df = pd.DataFrame([{"startup_id": 9, "company_name": "Lumen", "short_description": "Photonic processors.",
                        "Your pitch": "Light-based chips for optimisation."},
                       {"startup_id": 8, "company_name": "Bakery", "short_description": "Bread delivery.",
                        "Your pitch": ""}]).fillna("")
    apps = catalogs.applications_catalog_from_df(df)
    tool_search.build_index(apps, FakeLLM(embeds=True))
    records = ask.records_from_sources(apps, {}, [])
    llm = FakeLLM(_judge_reply({"Lumen": ("core", "Light-based chips for optimisation"),
                                "Bakery": ("core", "we bake quantum bread")}), embeds=True)
    matched, info = ask.match_topic({"topic": "quantum", "topic_terms": ["qubit"], "method": "llm"},
                                    records, llm, apps)
    assert info["method"] == "semantic"                    # Lumen shares no word with the topic
    assert [(r["name"], r["membership"]) for r in matched] == [("Lumen", "core")]


def test_without_a_topic_every_filtered_record_is_the_answer(records):
    matched, info = ask.match_topic({"topic": "", "topic_terms": []}, records, OFFLINE)
    assert len(matched) == len(records) and info["method"] == "all"


# ----------------------------------------------------------------- filters, breakdowns, headline
def test_filters_run_in_code_and_unknown_values_are_excluded(records):
    germany = ask.apply_filters(records, {"countries": ["Deutschland"]})
    assert [r["name"] for r in germany] == ["Q.ANT"]                    # "Stuttgart, DEU" is Germany
    assert [r["name"] for r in ask.apply_filters(records, {"countries": ["United States"]})] == ["Imaging Co"]
    kept, notes = ask._filter(records, {"founded_from": 2015}, [])
    assert [r["name"] for r in kept] == ["Q.ANT"]
    assert any("founding year" in n for n in notes)                     # GridWise and Flowstate: unknown, left out
    assert [r["name"] for r in ask.apply_filters(records, {"stages": ["prototype"]})] == ["Imaging Co"]
    kept, notes = ask._filter(records, {"partnership": ["collaborate"]}, [])
    assert [r["name"] for r in kept] == ["Q.ANT"]
    # GridWise and Flowstate applied without saying which partnership they sought.
    assert notes == ["2 records with no known partnership sought left out, because the question filters on it."]
    assert [r["name"] for r in ask.apply_filters(records, {"min_employees": 100})] == ["Q.ANT"]
    customers = ask.apply_filters(records, {}, ["siemens_customer"])
    assert {r["name"] for r in customers} == {"Q.ANT", "GridWise"}
    assert {r["name"] for r in ask.apply_filters(records, {}, ["xcelerator_partner"])} == {"Q.ANT", "Flowstate"}


def test_an_xcelerator_seller_marks_a_known_startup_and_adds_no_company(applications):
    sellers = {"available": True, "entries": XCELERATOR["entries"] + [
        {"name": "IBM", "topics": ["Quantum"], "description": "Quantum computing and consulting.",
         "url": "https://www.siemens.com/en-us/ecosystem/ibm/"}]}
    records = ask.records_from_sources(applications, sellers, [])
    assert "IBM" not in {r["name"] for r in records}
    assert {r["name"] for r in ask.apply_filters(records, {}, ["xcelerator_partner"])} == {"Q.ANT", "Flowstate"}
    assert ask.records_from_sources({}, sellers, []) == []


def test_breakdowns_count_in_code_with_an_unknown_bucket(records):
    b = {k: {bar["label"]: bar for bar in bars} for k, bars in ask.breakdowns(records).items()}
    assert b["country"]["Germany"]["ids"] == ["rec:q-ant"]
    assert b["country"]["Unknown"]["ids"] == ["rec:flowstate", "rec:gridwise"]
    assert b["founded"]["2015–2019"]["count"] == 1 and b["founded"]["2010–2014"]["ids"] == ["rec:imaging-co"]
    assert b["stage"]["Early market"]["ids"] == ["rec:q-ant"]
    assert b["source"]["Xcelerator partner"]["count"] == 2
    # Q.ANT is a customer twice over (application and evidence) but one record in the bar.
    assert b["relationship"]["Siemens is a customer"]["ids"] == ["rec:gridwise", "rec:q-ant"]
    assert all(bar["count"] == len(bar["ids"]) for bars in b.values() for bar in bars.values())
    counts = [bar["count"] for bar in ask.breakdowns(records)["country"]]
    assert counts == sorted(counts, reverse=True)


def test_the_headline_shows_tracxns_figure_only_as_tracxn_gave_it():
    siemens = {"total": 8, "core": 6, "mentions": 2, "method": "semantic"}
    assert ask.headline(siemens, {"status": "used", "total": 312}) == \
        "Siemens' records: 8 startups (6 core, 2 mention it) · Market (Tracxn): 312"
    assert ask.headline(siemens, {"status": "no_total", "total": None}) == \
        "Siemens' records: 8 startups (6 core, 2 mention it)"
    assert ask.headline(siemens, {"status": "not_connected", "total": None}).endswith("mention it)")
    wide = ask.headline(siemens, {"status": "used", "total": 900, "total_scope": "unfiltered",
                                  "query": {"unmapped": ["countries"]}})
    assert wide.endswith("Market (Tracxn, not filtered by country): 900")


# ----------------------------------------------------------------- the answer
class FakeTracxn:
    def __init__(self, reply=None, error=None):
        self.reply, self.error, self.plans = reply, error, []

    def market_query(self, plan, limit=50):
        self.plans.append(plan)
        if self.error:
            raise self.error
        return self.reply


QUESTION_PLAN = {"intent": "count", "topic": "quantum", "topic_terms": ["quantum"], "filters": {},
                 "relationships": [], "method": "offline"}


def _answer(applications, tracxn=None, **kw):
    return ask.answer_question("How many startups work in quantum?", QUESTION_PLAN, llm=OFFLINE,
                               applications=applications, xcelerator=XCELERATOR, run_results=[], tracxn=tracxn, **kw)


def test_without_tracxn_there_is_no_market_count_and_the_notes_say_so(applications):
    partials = []
    result = _answer(applications, on_partial=lambda section, data: partials.append(section))
    assert partials[0] == "plan" and "siemens" in partials
    assert result["kind"] == "answer" and result["market"]["status"] == "not_connected"
    assert result["market"]["total"] is None and "Market" not in result["headline"]
    assert any("not connected" in n for n in result["notes"])
    assert result["siemens"]["total"] == 3 and result["siemens"]["core"] == 0     # offline: mentions only


def test_tracxns_total_is_used_as_returned_and_its_raw_record_is_dropped(applications):
    tracxn = FakeTracxn({"companies": [{"name": "PsiQuantum", "website": "https://psiquantum.com",
                                        "description": "Photonic quantum computers.", "provider_record": {"x": 1}}],
                         "total": 312, "tool": "search_companies", "arguments": {"query": "quantum"}, "unmapped": []})
    result = _answer(applications, tracxn)
    market = result["market"]
    assert market["status"] == "used" and market["total"] == 312 and market["total_scope"] == "as_asked"
    assert market["companies"][0]["id"] == "mkt:psiquantum" and market["companies"][0]["source"] == "tracxn"
    assert "provider_record" not in json.dumps(market)
    assert result["headline"].endswith("Market (Tracxn): 312")
    assert {"provider": "tracxn", "status": "used"} in result["sources"]


def test_a_tracxn_total_it_could_not_filter_is_never_the_filtered_count(applications):
    tracxn = FakeTracxn({"companies": [{"name": "A", "description": "x"}], "total": 900, "tool": "q",
                         "arguments": {}, "unmapped": ["countries"]})
    result = _answer(applications, tracxn)
    assert result["market"]["total_scope"] == "unfiltered"
    assert "not filtered by country" in result["headline"]
    assert any("not filtered by country" in n for n in result["notes"])


@pytest.mark.parametrize("reply, error, status", [
    (None, TracxnError("timeout"), "unavailable"),
    (None, AttributeError("market_query"), "unavailable"),
    (None, TracxnError("Nothing to ask Tracxn"), "empty"),
    ({"companies": [{"name": "A", "description": "x"}], "total": None}, None, "no_total"),
    ({"companies": [], "total": None}, None, "empty"),
])
def test_market_status_follows_what_tracxn_did(applications, reply, error, status):
    result = _answer(applications, FakeTracxn(reply, error))
    assert result["market"]["status"] == status and result["market"]["total"] is None


def test_a_cached_records_index_is_used_instead_of_rebuilding(applications, records):
    only = [r for r in records if r["name"] == "Flowstate"]
    result = _answer(applications, records=only)
    assert [r["name"] for r in result["siemens"]["records"]] == ["Flowstate"]


def test_narrowing_filters_the_found_records_and_an_empty_narrowing_restores(applications):
    result = _answer(applications)
    narrowed = ask.narrow(result, filters={"countries": ["Germany"]})
    assert narrowed["siemens"]["total"] == 1 and narrowed["narrowed"]["before"] == 3
    assert narrowed["unnarrowed"]["siemens"]["total"] == 3
    assert narrowed["headline"].startswith("Siemens' records: 1 startup ")
    again = ask.narrow(narrowed, text="only in the USA", llm=OFFLINE)       # from the original, not the narrowed
    assert [r["name"] for r in again["siemens"]["records"]] == ["Imaging Co"]
    restored = ask.narrow(again)
    assert restored["siemens"] == result["siemens"] and restored["narrowed"] is None
    assert restored["headline"] == result["headline"]


def test_narrowing_text_goes_through_the_closed_enums(applications):
    result = _answer(applications)
    llm = FakeLLM(lambda p: json.dumps({"filters": {"stages": ["prototype", "unicorn"]}, "relationships": ["x"]}))
    narrowed = ask.narrow(result, text="only prototypes", llm=llm)
    assert narrowed["narrowed"]["filters"]["stages"] == ["prototype"]
    assert narrowed["narrowed"]["filters"]["relationships"] == []
    assert [r["name"] for r in narrowed["siemens"]["records"]] == ["Imaging Co"]


def test_answer_facts_are_numbered_and_sourced(applications):
    tracxn = FakeTracxn({"companies": [{"name": "PsiQuantum", "website": "https://psiquantum.com",
                                        "description": "Photonic quantum computers."}], "total": 1})
    result = _answer(applications, tracxn)
    facts = ask.answer_facts(result)
    assert [f["id"] for f in facts] == [f"R{i}" for i in range(1, len(facts) + 1)]
    texts = " ".join(f["text"] for f in facts)
    assert "PsiQuantum — what it does (from Tracxn)" in texts
    assert "quoting its description" in texts
    assert any(f["url"].startswith("https://www.siemens.com") for f in facts)
    only = ask.answer_facts(result, ids=["mkt:psiquantum"])
    assert only and all(f["text"].startswith("PsiQuantum") for f in only)
