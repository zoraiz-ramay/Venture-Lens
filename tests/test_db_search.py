"""Zorro's database search: what the SQL may read, how rows are cited, and when it answers at all.

The catalogs are small fakes and the model is a Mock, so nothing here embeds or calls a provider.
The research database is a real store file, so the views are checked against the real schema: a
column renamed in api/store.py breaks a view here rather than in a reviewer's chat.
"""
from __future__ import annotations

import json
import sqlite3
from unittest.mock import Mock

import pytest

from core import chat, db_search


def _cat(name, entries):
    return {"name": name, "available": True, "checksum": f"{name}-{len(entries)}", "entries": entries, "reason": ""}


CATS = {
    "applications": _cat("applications", [
        {"name": "11", "company": "Axle Robotics", "website": "https://axle.test", "short_description": "Robot arms",
         "pitch": "Anomaly detection on machine data for robot cells", "differentiation": "",
         "facts": {"hq": {"value": "Berlin, Germany"}, "funding": {"value": "€2.8M"}, "founded": {"value": "2019"},
                   "partnership": {"value": "Connect: Ecosystem Partner | Collaborate: Venture Clienting"}}},
        {"name": "12", "company": "Bolt Energy", "website": "", "short_description": "Grid batteries",
         "pitch": "Battery storage for utilities", "differentiation": "",
         "facts": {"hq": {"value": "Tel-aviv, IL"}, "funding": {"value": "€785K"}}},
    ]),
    "tools": _cat("siemens_tools", [{"id": "tool:process-simulate", "name": "Process Simulate", "category": "Simulation",
                                      "division": "DI SW", "description": "Virtual commissioning of robotic processes",
                                      "url": "https://sw.siemens.test/ps"}]),
    "xcelerator_sellers": _cat("xcelerator", [{"id": "seller:24-vision", "name": "24 VISION", "industries": ["Automotive"],
                                               "topics": ["Efficiency"], "regions": [], "motion": ["Build"],
                                               "description": "AI quality control", "url": "https://x.test/24"}]),
    "department_needs": _cat("department_needs_index", [
        {"id": "need:si-01", "name": "need:si-01", "department": "Smart Infrastructure", "category": "Automate",
         "capability": "Process Automation", "description": "Automating approvals", "keywords": ["RPA"]}]),
}


@pytest.fixture(autouse=True)
def fake_catalogs(monkeypatch):
    monkeypatch.setattr(db_search, "_sources", lambda: CATS)
    db_search._master.clear()
    db_search._vocab.clear()


@pytest.fixture()
def research(monkeypatch, tmp_path):
    """A real store file holding one evaluated company, its investor, and what must stay private."""
    from api import store
    monkeypatch.setattr(store, "DB_PATH", str(tmp_path / "runs db.sqlite"))     # a space, as on OneDrive
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    run_id = store.save_run({"company": "Humanoid", "found": True, "profile": {}})
    store.set_my_field("oid-1", "Humanoid", field="Revenue", value="$1", label="Your figure", basis="", source_url="")
    con = sqlite3.connect(store.DB_PATH)
    cid = con.execute("SELECT id FROM companies WHERE name='Humanoid'").fetchone()[0]
    con.execute("INSERT INTO investors(company_id, name, source_url, provider, updated_at) VALUES (?,?,?,?,?)",
                (cid, "Prime Movers Lab", "https://news.test/round", "research", "2026-12-01"))
    con.execute("INSERT INTO sessions(user_oid, user_upn, started_at) VALUES ('oid-1', 'a@siemens.com', 'now')")
    con.commit()
    con.close()
    return {"path": store.DB_PATH, "run_id": run_id, "company_id": cid}


# ------------------------------------------------------------------ what a query may read

def test_catalog_tables_are_queryable_with_parsed_numbers_and_tags():
    out = db_search.run_query("SELECT a.id, company, funding_amount FROM applications a JOIN tags t ON t.id = a.id "
                              "WHERE t.kind = 'partnership' AND t.value = 'Connect: Ecosystem Partner'")
    assert out["rows"] == [("app:11", "Axle Robotics", 2_800_000.0)] and out["tables"] == ["applications", "tags"]


def test_research_is_readable_only_through_its_views(research):
    out = db_search.run_query("SELECT c.id, c.name, i.name FROM companies c JOIN investors i ON i.company_id = c.id",
                              research_db=research["path"])
    assert out["rows"] == [(research["company_id"], "Humanoid", "Prime Movers Lab")]
    assert db_search.run_query("SELECT id, depth FROM evaluations", research_db=research["path"])["rows"] == [
        (research["run_id"], "basic")]


@pytest.mark.parametrize("sql", [
    "SELECT * FROM research.sessions",                     # who signed in
    "SELECT value FROM research.my_fields",                # a reviewer's own figures
    "SELECT result_json FROM research.runs",               # a column no view exposes
    "SELECT name FROM research.companies",                 # a research table, not through its view
    "SELECT name FROM sqlite_master",
    "SELECT * FROM temp.sqlite_master",
    "WITH x AS (SELECT 1) INSERT INTO tools(id) SELECT 1 FROM x",
    "SELECT load_extension('evil')",
])
def test_anything_outside_the_exposed_tables_is_refused_by_sqlite(research, sql):
    with pytest.raises(db_search.QueryRefused):
        db_search.run_query(sql, research_db=research["path"])


@pytest.mark.parametrize("sql", ["DELETE FROM tools", "PRAGMA table_info(tools)", "SELECT 1; DROP TABLE tools",
                                 "ATTACH 'x.db' AS x", ""])
def test_only_a_single_select_is_run(sql):
    with pytest.raises(db_search.QueryRefused):
        db_search.run_query(sql)


def test_a_runaway_query_is_stopped(monkeypatch):
    monkeypatch.setattr(db_search, "QUERY_SECONDS", 0.2)
    with pytest.raises(db_search.QueryRefused, match="ran past"):
        db_search.run_query("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c")


def test_a_query_cannot_change_the_catalogs_for_the_next_one():
    db_search.run_query("SELECT id FROM tools")
    assert db_search.run_query("SELECT count(*) FROM tools")["rows"] == [(1,)]


# ------------------------------------------------------------------ citing rows

def test_each_row_is_cited_by_its_page_in_the_app_or_its_stored_source(research):
    apps = db_search.run_query("SELECT company, id FROM applications ORDER BY id")
    assert [s["url"] for s in db_search.cite_rows(apps, CATS)] == [
        "/explore?db=applications&q=Axle%20Robotics", "/explore?db=applications&q=Bolt%20Energy"]
    inv = db_search.run_query("SELECT company_id, name, source_url FROM investors", research_db=research["path"])
    assert db_search.cite_rows(inv, CATS, research["path"])[0]["url"] == "https://news.test/round"
    co = db_search.run_query("SELECT id, name FROM companies", research_db=research["path"])
    src = db_search.cite_rows(co, CATS, research["path"])[0]
    assert src == {"title": "Evaluated startup: Humanoid", "url": f"/startup/{research['run_id']}", "snippet": "",
                   "kind": "database"}


def test_an_aggregate_is_cited_by_the_database_it_counted():
    out = db_search.run_query("SELECT department, count(*) FROM department_needs GROUP BY department")
    assert db_search.cite_rows(out, CATS)[0]["url"] == "/explore?db=needs"


def test_a_catalog_row_selected_without_its_text_is_read_with_it():
    bare = db_search.run_query("SELECT id, company, hq FROM applications WHERE id = 'app:11'")
    assert "about=Robot arms Anomaly detection on machine data" in db_search.rows_as_facts(bare, CATS)
    full = db_search.run_query("SELECT id, company, pitch FROM applications WHERE id = 'app:11'")
    assert "about=" not in db_search.rows_as_facts(full, CATS)


def test_a_semantic_lookup_without_an_index_ranks_by_words_and_says_so():
    ids, how = db_search.semantic_lookup("applications", "anomaly detection on machine data", CATS, None)
    assert ids == ["app:11"] and how == "words"


# ------------------------------------------------------------------ Zorro answering from the databases

def model(*replies, web=None):
    llm = Mock(available=True, last_error="")
    llm.complete.side_effect = list(replies)
    llm.web_answer.return_value = web
    return llm


PLAN = json.dumps({"semantic": [{"table": "applications", "query": "anomaly detection"}],
                   "sql": "SELECT a.id, a.company, a.hq FROM semantic_hits s JOIN applications a ON a.id = s.id "
                          "WHERE s.tbl = 'applications' ORDER BY s.rank"})
WEB = {"text": "From the web [1].", "sources": [{"title": "w", "url": "https://w.test"}]}


def test_zorro_answers_a_database_question_from_rows_with_their_links():
    llm = model(PLAN, "One applicant fits: Axle Robotics in Berlin [D1].")
    out = chat.chat_assistant("Which applicants do anomaly detection?", llm=llm, persona="zorro")
    assert out["provider"] == "database" and out["answer"] == "One applicant fits: Axle Robotics in Berlin [1]."
    assert out["evidence"][0]["url"] == "/explore?db=applications&q=Axle%20Robotics"
    assert out["database"]["semantic"][0]["method"] == "words" and "semantic_hits" in out["database"]["sql"]
    llm.web_answer.assert_not_called()
    answer_prompt = llm.complete.call_args_list[1].args[0]
    assert "D1: id=app:11; company=Axle Robotics" in answer_prompt and "not filtered" in answer_prompt


def test_citations_are_renumbered_in_the_order_they_are_used():
    plan = json.dumps({"sql": "SELECT id, company FROM applications ORDER BY id"})
    out = chat.chat_assistant("List the applicants", llm=model(plan, "Bolt [D2] and Axle [D1]."), persona="zorro")
    assert out["answer"] == "Bolt [1] and Axle [2]."
    assert [e["title"] for e in out["evidence"]] == ["Startup applications: Bolt Energy", "Startup applications: Axle Robotics"]


def test_a_question_not_about_the_databases_never_plans_a_query():
    llm = model(web=WEB)
    out = chat.chat_assistant("Who are Humanoid's closest competitors?", llm=llm, persona="zorro")
    assert out["provider"] == "web" and llm.complete.call_count == 0


@pytest.mark.parametrize("replies, note", [
    ([json.dumps({"web": True})], ""),                                          # the plan says it cannot
    ([PLAN, "Axle is a robotics firm."], "did not cover"),                      # an answer citing no row
    ([PLAN, "SEARCH: applicants anomaly detection"], "did not cover"),
    (["not json"], ""),
])
def test_what_the_databases_cannot_answer_goes_on_to_the_web(replies, note):
    llm = model(*replies, web=WEB)
    out = chat.chat_assistant("Which applicants do anomaly detection?", llm=llm, persona="zorro")
    assert out["provider"] == "web" and note in out["note"]


def test_a_failed_query_is_repaired_once():
    bad = json.dumps({"sql": "SELECT nope FROM applications"})
    good = json.dumps({"sql": "SELECT id, company FROM applications WHERE hq LIKE '%IL%'"})
    llm = model(bad, good, "Bolt Energy [D1].")
    out = chat.chat_assistant("Which applicants are from Israel?", llm=llm, persona="zorro")
    assert out["provider"] == "database" and out["evidence"][0]["title"] == "Startup applications: Bolt Energy"
    assert "no such column" in llm.complete.call_args_list[1].args[0]


def test_no_match_after_the_repair_is_said_plainly_with_the_query():
    empty = json.dumps({"sql": "SELECT id, company FROM applications WHERE hq LIKE '%Narnia%'"})
    llm = model(empty, empty, web=WEB)
    out = chat.chat_assistant("Which applicants are from Narnia?", llm=llm, persona="zorro")
    assert out["answer"] == "No entry in Startup applications matches that [1]."
    assert out["evidence"][0]["url"] == "/explore?db=applications" and "Narnia" in out["database"]["sql"]
    assert llm.complete.call_count == 2
    llm.web_answer.assert_not_called()


@pytest.mark.parametrize("question, database", [
    # The questions Zorro opens with (ui zorro/topics.js): the database ones must reach the databases,
    # the web ones must not spend a planning call.
    ("Which startups in our applications database are most like Humanoid?", True),
    ("Which Xcelerator sellers already offer something like Humanoid?", True),
    ("Which Siemens tools could Humanoid build on?", True),
    ("List the applicants in our database that work on humanoid robotics", True),
    ("Which department needs could Humanoid answer?", True),
    ("Chart the funding of the applicants most like Humanoid", True),
    ("Who are its closest competitors?", False),
    ("How big is Humanoid's market, and how fast is it growing?", False),
    ("Summarise Humanoid in three lines", False),
])
def test_the_opening_questions_go_where_they_can_be_answered(question, database):
    assert chat.zorro_wants_database(question) is database


def test_a_follow_up_stays_on_the_databases():
    plan = json.dumps({"sql": "SELECT id, company FROM applications WHERE hq LIKE '%Germany%'"})
    out = chat.chat_assistant("and which of those are in Germany?", llm=model(plan, "Axle [D1]."), persona="zorro",
                              history=[{"role": "user", "text": "Which applicants do robotics?"},
                                       {"role": "assistant", "text": "Axle and Bolt."}])
    assert out["provider"] == "database"


def test_the_plain_assistant_does_not_query_the_databases():
    llm = model(web=WEB)
    assert chat.chat_assistant("Which applicants do robotics?", llm=llm)["provider"] == "web"


@pytest.mark.parametrize("question, out", [
    ("Write a SQL query for the applicants based in Berlin", False),        # he runs it and answers
    ("Generate a SQL query for their customers", True),                     # names no database: code
    ("Write python code to query the applicants database", True),
])
def test_asking_for_sql_over_the_databases_is_not_a_code_request(question, out):
    assert chat.zorro_out_of_scope(question) is out


def test_a_chart_from_database_rows_is_drawn_with_its_in_app_sources(monkeypatch, research):
    from fastapi.testclient import TestClient
    from api import main, store
    canvas = ('CANVAS {"type": "bar", "title": "Funding of robotics applicants", "labels": ["Axle"], '
              '"series": [{"name": "Funding", "values": [2.8]}], "unit": "€M"}')
    monkeypatch.setattr(main, "run_brief", lambda res: ("", None))
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    seen = {}
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: seen.update(kw) or {
        "answer": f"Axle raised €2.8M [1].\n{canvas}", "provider": "database", "source": chat.DATABASE_SOURCE, "note": "",
        "evidence": [{"title": "Startup applications: Axle Robotics", "url": "/explore?db=applications&q=Axle"}]})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    r = client.post("/api/ask", headers={"X-CSRF-Token": client.cookies.get("sea_csrf")},
                    json={"question": "chart funding of robotics applicants", "run_id": research["run_id"],
                          "persona": "zorro"}).json()
    assert r["canvas_item"]["sources"][0]["url"] == "/explore?db=applications&q=Axle"
    assert seen["research_db"] == store.DB_PATH


def test_an_email_names_a_database_source_instead_of_a_link_nobody_outside_can_open():
    email = chat.email_with_sources({"subject": "s", "body": "Axle raised €2.8M [1]."},
                                    [{"title": "Startup applications: Axle", "url": "/explore?db=applications&q=Axle"}])
    assert email["body"].endswith("[1] Startup applications: Axle — Venture Lens databases")
