"""The assistant's source order: Tracxn first, the model's own web search second, never DuckDuckGo.

Everything here is faked — Tracxn only resolves with a reviewer's own OAuth token, and a real web
search costs a model call — so what is pinned is the routing and the labelling: an answer says
where it came from, and a model answering from memory is never presented as a searched one.
"""
from __future__ import annotations

import json
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from core import chat, web
from core.llm import LLMClient, _cite
from core.tracxn import TracxnClient, TracxnError


@pytest.fixture(autouse=True)
def no_duckduckgo(monkeypatch):
    """Any DuckDuckGo call from the assistant path fails the test."""
    def refuse(*a, **k):
        raise AssertionError("the assistant must not use DuckDuckGo")
    monkeypatch.setattr(web, "ddg_search", refuse)
    monkeypatch.setattr(web, "_ddg_many", refuse)
    monkeypatch.setattr(chat, "ddg_search", refuse)


def model(web_result=None, text="From memory."):
    llm = Mock(available=True, last_error="")
    llm.complete.return_value = text
    llm.web_answer.return_value = web_result
    return llm


WEB = {"text": "Radical Dot raised a seed round [1].", "sources": [{"title": "eu-startups.com", "url": "https://eu-startups.com/x"}], "queries": ["Radical Dot funding"]}


def test_a_connected_tracxn_answers_first_and_the_web_is_not_searched():
    llm = model(WEB, text="Tracxn lists Radical Dot as a seed-stage chemical recycler.")
    tracxn = Mock()
    tracxn.research.return_value = [{"tool": "get_company", "text": '{"name": "Radical Dot"}',
                                     "companies": [{"name": "Radical Dot", "website": "radicaldot.com", "description": "Oxolysis"}]}]
    out = chat.chat_assistant("What does Radical Dot do?", llm=llm, tracxn=tracxn, context_company="Radical Dot")
    assert out["provider"] == "tracxn" and out["source"] == "Tracxn"
    assert out["evidence"][0]["title"] == "Radical Dot"
    llm.web_answer.assert_not_called()
    assert "Startup in focus: Radical Dot" in tracxn.research.call_args.args[0]


@pytest.mark.parametrize("tracxn_result, note", [
    (TracxnError("down"), "Tracxn could not be reached"),
    ([], "Tracxn had no data on this"),
])
def test_tracxn_failure_or_silence_falls_back_to_web_search_and_says_so(tracxn_result, note):
    tracxn = Mock()
    if isinstance(tracxn_result, Exception):
        tracxn.research.side_effect = tracxn_result
    else:
        tracxn.research.return_value = tracxn_result
    out = chat.chat_assistant("Radical Dot funding?", llm=model(WEB), tracxn=tracxn)
    assert out["provider"] == "web" and out["evidence"][0]["url"] == "https://eu-startups.com/x"
    assert out["note"].startswith(note)


def test_without_tracxn_the_models_web_search_answers_with_its_citations():
    llm = model(WEB)
    out = chat.chat_assistant("Who competes with Radical Dot?", llm=llm, history=[
        {"role": "user", "text": "Tell me about Radical Dot"}, {"role": "assistant", "text": "A chemical recycler."}])
    assert out["source"] == "Web search (AI)" and out["note"] == ""
    prompt = llm.web_answer.call_args.args[0]
    assert "Reviewer: Tell me about Radical Dot" in prompt and "Assistant: A chemical recycler." in prompt


def test_a_model_that_cannot_search_is_labelled_unverified_not_web():
    out = chat.chat_assistant("Market size of chemical recycling?", llm=model(None))
    assert out["provider"] == "model" and out["evidence"] == []
    assert "unverified" in out["source"] and "not available" in out["note"]


def test_no_model_says_so():
    out = chat.chat_assistant("Anything", llm=Mock(available=False))
    assert out["provider"] == "none"


# ------------------------------------------------------------------ the evaluation in focus

RUN = {"company": "Radical Dot", "summary": "Chemical recycling of mixed plastic waste.",
       "profile": {"hq": "Munich, DE", "funding": "€2.8M"},
       "profile_sources": {"hq": {"origin": "web", "url": "https://radicaldot.com/about"}},
       "deep_profile": {"commercial": {"investors": [{"name": "UVC Partners", "source_url": "https://uvc.test/news"},
                                                     {"name": "None", "source_url": "https://x.test"}]},
                        "founders": [{"name": "Andreas Wagner", "role": "CEO", "source_url": "https://radicaldot.com/team"}]},
       "trend": {"landscape": {"competitors": [{"name": "BlueAlp", "note": "Plastic upcycling", "source_url": "https://bluealp.test"}],
                               "market_size": {"value": "$15B", "cagr": "None", "as_of": "2030", "source_url": "https://m.test"}}}}


def test_the_brief_is_the_runs_sourced_facts_each_with_its_source_and_no_placeholder_values():
    text, facts = chat.run_brief(RUN)
    by_text = {f["text"]: f for f in facts}
    assert by_text["Investor: UVC Partners"]["url"] == "https://uvc.test/news"
    assert by_text["Headquarters: Munich, DE"]["url"] == "https://radicaldot.com/about"
    assert by_text["Market size $15B (as of 2030)"]["url"] == "https://m.test"     # "None" CAGR left out
    assert "Investor: None" not in by_text
    assert text.startswith("R1: Radical Dot: Chemical recycling") and all(f["id"] in text for f in facts)


def test_a_question_the_evaluation_answers_is_answered_from_it_without_any_search():
    _, facts = chat.run_brief(RUN)
    rid = next(f["id"] for f in facts if f["text"] == "Investor: UVC Partners")
    llm = model(WEB, text=f"Radical Dot is backed by UVC Partners [{rid}].\n- Its HQ is Munich [R2].")
    tracxn = Mock()
    out = chat.chat_assistant("Who funds it?", llm=llm, tracxn=tracxn, context_company="Radical Dot", run_facts=facts)
    assert out["provider"] == "run" and out["source"] == "This evaluation"
    assert out["answer"] == "Radical Dot is backed by UVC Partners [1].\n- Its HQ is Munich [2]."   # renumbered like a web answer
    assert [e["url"] for e in out["evidence"]] == ["https://uvc.test/news", "https://radicaldot.com/about"]
    llm.web_answer.assert_not_called()
    tracxn.research.assert_not_called()
    assert llm.complete.call_args.kwargs["reasoning"] == "none"


def test_grouped_citations_are_split_and_linked_like_single_ones():
    _, facts = chat.run_brief(RUN)
    llm = model(WEB, text="Backed by UVC Partners and led by Andreas Wagner [R7, R6].")
    out = chat.chat_assistant("Who funds and runs it?", llm=llm, run_facts=facts)
    assert out["answer"] == "Backed by UVC Partners and led by Andreas Wagner [1][2]."
    assert len(out["evidence"]) == 2


def test_when_the_facts_do_not_answer_the_model_names_a_better_search_and_it_is_used():
    _, facts = chat.run_brief(RUN)
    llm = model(WEB, text="SEARCH: Radical Dot Oxolysis pilot plant news 2026")
    out = chat.chat_assistant("Any news this month?", llm=llm, context_company="Radical Dot", run_facts=facts)
    assert out["provider"] == "web"
    prompt = llm.web_answer.call_args.args[0]
    assert "Suggested search: Radical Dot Oxolysis pilot plant news 2026" in prompt
    assert "Investor: UVC Partners" not in prompt               # only the headline facts travel to the search
    assert llm.web_answer.call_args.kwargs["thinking_budget"] == chat.CHAT_SEARCH_THINKING


def test_the_suggested_search_always_names_the_startup():
    _, facts = chat.run_brief(RUN)
    llm = model(WEB, text="SEARCH: top risks chemical recycling startups")
    chat.chat_assistant("What are the top risks?", llm=llm, context_company="Radical Dot", run_facts=facts)
    assert "Suggested search: Radical Dot top risks chemical recycling startups" in llm.web_answer.call_args.args[0]


def test_a_half_answer_searches_for_what_it_says_is_missing():
    _, facts = chat.run_brief(RUN)
    llm = model(WEB, text="The market is $15B [R4].\nNot covered: the market's growth rate.")
    out = chat.chat_assistant("How big is its market and how fast is it growing?", llm=llm,
                              context_company="Radical Dot", run_facts=facts)
    assert out["provider"] == "web"
    assert "Suggested search: Radical Dot the market's growth rate." in llm.web_answer.call_args.args[0]


def test_a_grounded_answer_written_twice_is_shown_once():
    from core.llm import _drop_repeat
    once = "No specific risks for Radical Dot were found in the results. General risks:\n- Feedstock [1]."
    assert _drop_repeat(once + "\n\nNot covered: x." + once) == once + "\n\nNot covered: x."
    assert _drop_repeat(once) == once


def test_an_answer_that_cites_no_fact_is_not_shown_as_the_evaluations():
    _, facts = chat.run_brief(RUN)
    out = chat.chat_assistant("Who funds it?", llm=model(WEB, text="Probably some VCs."), run_facts=facts)
    assert out["provider"] == "web"                                   # fell through to a sourced search


def test_the_history_resent_with_each_question_is_short():
    history = [{"role": "assistant" if i % 2 else "user", "text": "x" * 2000} for i in range(10)]
    ctx = chat._conversation(history)
    assert ctx.count("Reviewer:") + ctx.count("Assistant:") == 4
    assert len(ctx) < 2200


# ------------------------------------------------------------------ Tracxn research planning

def rpc_script(tools, results):
    """initialize, initialized, tools/list, then one reply per tools/call."""
    return Mock(side_effect=[{"protocolVersion": "2025-03-26"}, {}, {"tools": tools}, *results])


def test_research_runs_only_read_only_tools_with_schema_valid_arguments(monkeypatch):
    tools = [
        {"name": "get_company_profile", "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
        {"name": "search_companies", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}},
        {"name": "update_watchlist", "inputSchema": {"type": "object"}},
    ]
    llm = Mock(available=True)
    llm.complete.return_value = json.dumps({"calls": [
        {"name": "update_watchlist", "arguments": {}},                 # mutating: never listed, never called
        {"name": "get_company_profile", "arguments": {"name": 7}},     # fails its schema: dropped
        {"name": "search_companies", "arguments": {"query": "chemical recycling"}}]})
    llm.parse_json = LLMClient.parse_json
    client = TracxnClient("never-log-this", llm=llm)
    rpc = rpc_script(tools, [{"content": [{"type": "text", "text": json.dumps({"companies": [{"name": "Alpha", "description": "Pyrolysis"}]})}]}])
    monkeypatch.setattr(client, "_rpc", rpc)
    out = client.research("Who competes with Radical Dot?")
    calls = [c.args[1] for c in rpc.call_args_list if c.args[0] == "tools/call"]
    assert calls == [{"name": "search_companies", "arguments": {"query": "chemical recycling"}}]
    assert out[0]["tool"] == "search_companies" and out[0]["companies"][0]["name"] == "Alpha"
    assert "update_watchlist" not in llm.complete.call_args.args[0]


def test_research_without_a_model_refuses_rather_than_guessing():
    with pytest.raises(TracxnError):
        TracxnClient("never-log-this").research("anything")


# ------------------------------------------------------------------ Gemini citations

def test_citations_land_on_utf8_byte_offsets_and_number_sources_in_citation_order():
    text = "Radical Dot’s Oxolysis is low-temperature. It raised €2.8M."
    first = len("Radical Dot’s Oxolysis is low-temperature.".encode("utf-8"))
    chunks = [{"web": {"uri": "https://a.test", "title": "a.test"}}, {"web": {"uri": "https://b.test", "title": "b.test"}}]
    supports = [{"segment": {"endIndex": first}, "groundingChunkIndices": [1]},
                {"segment": {"endIndex": len(text.encode("utf-8"))}, "groundingChunkIndices": [0, 1]}]
    cited, sources = _cite(text, supports, chunks)
    assert cited == "Radical Dot’s Oxolysis is low-temperature.[1] It raised €2.8M.[1][2]"
    assert [s["url"] for s in sources] == ["https://b.test", "https://a.test"]


# ------------------------------------------------------------------ the endpoint

def test_the_endpoint_passes_history_and_the_reviewers_tracxn_connection(monkeypatch):
    from api import main
    seen = {}
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: "tracxn-client")
    def fake(question, **kw):
        seen.update(kw, question=question)
        return {"answer": "ok", "evidence": [], "source": "Tracxn", "provider": "tracxn", "note": ""}
    monkeypatch.setattr(main.core, "chat_assistant", fake)
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    res = client.post("/api/ask", headers={"X-CSRF-Token": client.cookies.get("sea_csrf")},
                      json={"question": "And their competitors?", "history": [{"role": "user", "text": "Radical Dot?"}]})
    assert res.status_code == 200 and res.json()["provider"] == "tracxn"
    assert seen["tracxn"] == "tracxn-client" and seen["history"] == [{"role": "user", "text": "Radical Dot?"}]


# ------------------------------------------------------------------ the stored conversation

def test_a_conversation_is_kept_per_reviewer_and_capped():
    from api import store
    store.clear_chat("oid-alice", "chat-cap-co")
    store.append_chat("oid-alice", "chat-cap-co", [{"role": "user", "text": f"q{i}"} for i in range(store.CHAT_KEEP + 5)])
    kept = store.get_chat("oid-alice", "chat-cap-co")
    assert len(kept) == store.CHAT_KEEP and kept[-1]["text"] == f"q{store.CHAT_KEEP + 4}"
    assert store.get_chat("oid-bob", "chat-cap-co") == []                       # never another reviewer's


def test_asking_stores_the_turn_under_the_company_so_a_refreshed_run_resumes_it(monkeypatch):
    """The dock used to keep the chat in component state: a reload lost it, and so did an answer
    that landed after the reviewer moved on. Two runs of one company share one thread."""
    from api import main
    runs = {7101: {"company": "Chatresume GmbH"}, 7102: {"company": "Chatresume GmbH"}}
    monkeypatch.setattr(main.store, "get_run", lambda rid: runs.get(rid))
    monkeypatch.setattr(main, "run_brief", lambda res: ("", None))
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: {
        "answer": "Seed, from UVC.", "evidence": [], "source": "This evaluation", "provider": "run", "note": ""})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    csrf = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    client.delete("/api/my/chat?run_id=7101", headers=csrf)

    assert client.post("/api/ask", headers=csrf, json={"question": "Who funds it?", "run_id": 7101}).status_code == 200
    thread = client.get("/api/my/chat?run_id=7102").json()["messages"]           # the re-evaluated run
    assert [(m["role"], m["text"]) for m in thread] == [("user", "Who funds it?"), ("assistant", "Seed, from UVC.")]
    assert thread[1]["source"] == "This evaluation"
    assert client.get("/api/my/chat").json()["messages"] == [] or all(
        m["text"] != "Who funds it?" for m in client.get("/api/my/chat").json()["messages"])   # not the general thread

    assert client.delete("/api/my/chat?run_id=7102", headers=csrf).json() == {"cleared": True}
    assert client.get("/api/my/chat?run_id=7101").json()["messages"] == []


# ------------------------------------------------------------------ Zorro, the profile's helper

FACTS = [{"id": "R1", "text": "Humanoid builds robots for factories.", "url": "https://thehumanoid.ai"}]


def test_zorro_searches_for_himself_instead_of_reading_the_runs_facts_back():
    """Asked how a sentence works in practice, the run-facts step quoted the sentence's own source."""
    llm = model(WEB)
    out = chat.chat_assistant("How does this work in practice?", llm=llm, run_facts=FACTS,
                              context_company="Humanoid", persona="zorro")
    assert out["provider"] == "web"
    llm.complete.assert_not_called()                                    # no run-facts call at all
    prompt = llm.web_answer.call_args.args[0]
    assert "Humanoid builds robots for factories." in prompt            # the run still travels as context


def test_zorro_answers_briefly_labels_estimates_and_never_invents_a_figure():
    llm = model(WEB)
    chat.chat_assistant("What is Humanoid's revenue?", llm=llm, persona="zorro")
    system = llm.web_answer.call_args.kwargs["system"]
    assert "at most three short sentences" in system
    assert all(f"'{w}:'" in system for w in chat.ZORRO_LABELS)
    assert "Never give a figure no source states" in system
    assert "at most three" in system and "Cite only the sources you actually used" in system
    assert "no reference list" in system


def test_the_assistant_keeps_its_own_order_and_voice():
    llm = model(WEB, text="Humanoid builds robots [R1].")
    out = chat.chat_assistant("What does it build?", llm=llm, run_facts=FACTS, context_company="Humanoid")
    assert out["provider"] == "run"                                     # the run-facts step still answers
    assert "Zorro" not in llm.complete.call_args.kwargs["system"]


def test_a_zorro_question_reaches_the_assistant_as_zorro_and_stays_out_of_the_thread(monkeypatch):
    from api import main
    seen = {}
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: seen.update(kw) or {
        "answer": "ok", "evidence": [], "source": "Web search (AI)", "provider": "web", "note": ""})
    stored = []
    monkeypatch.setattr(main.store, "append_chat", lambda *a, **k: stored.append(a))
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    assert client.post("/api/ask", headers=headers, json={"question": "Revenue?", "persona": "zorro"}).status_code == 200
    assert seen["persona"] == "zorro" and stored == []
    assert client.post("/api/ask", headers=headers, json={"question": "Revenue?"}).status_code == 200
    assert seen["persona"] == "assistant" and len(stored) == 1
    assert client.post("/api/ask", headers=headers, json={"question": "Revenue?", "persona": "boss"}).status_code == 422



# ------------------------------------------------------------------ a reviewer's own figures, set through Zorro

@pytest.fixture()
def temp_db(monkeypatch, tmp_path):
    """A database of the test's own: a reviewer's figures are written to it."""
    from api import store
    monkeypatch.setattr(store, "DB_PATH", str(tmp_path / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    return store


def test_zorro_is_told_he_may_set_a_figure_for_the_reviewer_alone():
    system = chat._ZORRO_SYSTEM
    assert "SET_FIELD" in system and "only their own view" in system and "never a score" in system
    assert all(f in system for f in chat.MY_FIELDS)


@pytest.mark.parametrize("line, expected", [
    ('SET_FIELD {"field": "revenue", "value": "$80M", "label": "Estimated", "basis": "Seedtable range", "source": "https://s.test"}',
     {"field": "Revenue", "value": "$80M", "label": "Estimated", "basis": "Seedtable range", "source_url": "https://s.test"}),
    ('SET_FIELD {"field": "Revenue", "value": "$80M", "label": "Gospel", "source": "seedtable"}',      # unknown label, not a URL
     {"field": "Revenue", "value": "$80M", "label": "Your figure", "basis": "", "source_url": ""}),
    ('SET_FIELD {"field": "Valuation", "value": "$1B"}', None),                                         # not a profile figure
    ('SET_FIELD {"field": "Revenue", "value": ""}', None),
    ('SET_FIELD {"field": "Revenue", "value": "' + "9" * 81 + '"}', None),
    ("SET_FIELD {not json}", None),
])
def test_a_set_field_line_is_validated_and_never_shown(line, expected):
    text, action = chat.zorro_action(f"Set revenue to $80M for you.\n{line}")
    assert text == "Set revenue to $80M for you." and action == expected


def test_asking_zorro_to_set_a_figure_saves_it_for_that_reviewer_only(monkeypatch, temp_db):
    from api import main, store
    run_id = store.save_run({"company": "Myfields GmbH", "found": True, "profile": {}})
    monkeypatch.setattr(main, "run_brief", lambda res: ("", None))
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    answer = 'Set Revenue to $80M for you, labelled Estimated.\nSET_FIELD {"field": "Revenue", "value": "$80M", "label": "Estimated", "basis": "Seedtable", "source": ""}'
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: {"answer": answer, "evidence": [], "source": "Web search (AI)",
                                                                       "provider": "web", "note": ""})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    headers = {"X-CSRF-Token": client.cookies.get("sea_csrf")}
    out = client.post("/api/ask", headers=headers, json={"question": "label revenue as 80 million", "run_id": run_id, "persona": "zorro"}).json()
    assert out["answer"] == "Set Revenue to $80M for you, labelled Estimated."
    assert out["saved"]["value"] == "$80M" and out["fields"][0]["label"] == "Estimated"
    assert client.get(f"/api/runs/{run_id}/my-fields").json()["fields"][0]["field"] == "Revenue"
    assert store.list_my_fields("someone-else", "Myfields GmbH") == []                  # never another reviewer's
    assert store.get_run(run_id).get("profile") == {}                                     # the run itself is untouched
    assert client.delete(f"/api/runs/{run_id}/my-fields/Revenue", headers=headers).json() == {"fields": []}


def test_the_assistant_never_applies_a_set_field_line(monkeypatch, temp_db):
    from api import main, store
    run_id = store.save_run({"company": "Nofields GmbH", "found": True, "profile": {}})
    monkeypatch.setattr(main, "run_brief", lambda res: ("", None))
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: {"answer": 'x\nSET_FIELD {"field": "Revenue", "value": "$1"}',
                                                                       "evidence": [], "source": "s", "provider": "web", "note": ""})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    client.post("/api/ask", headers={"X-CSRF-Token": client.cookies.get("sea_csrf")}, json={"question": "set revenue", "run_id": run_id})
    assert store.list_my_fields("e2e", "Nofields GmbH") == [] and client.get(f"/api/runs/{run_id}/my-fields").json()["fields"] == []


# ------------------------------------------------------------------ Zorro's scope and canvas

@pytest.mark.parametrize("question, out", [
    ("Can you write a python script to scrape their site?", True),
    ("Fix this code for me: ```print(1)```", True),
    ("Generate a SQL query for their customers", True),
    ("How does Humanoid's code generation for robot tasks work in practice?", False),
    ("Compare Humanoid's funding with Figure's as a bar chart", False),
])
def test_an_obvious_request_for_code_is_out_of_scope(question, out):
    assert chat.zorro_out_of_scope(question) is out


def test_zorro_refuses_code_without_spending_a_model_call():
    llm = model(WEB)
    reply = chat.chat_assistant("write a python function that ranks startups", llm=llm, persona="zorro")
    assert reply["answer"] == chat.ZORRO_REFUSAL and reply["refused"] is True
    llm.web_answer.assert_not_called()
    llm.complete.assert_not_called()


def test_zorro_is_told_his_scope_and_how_to_use_the_canvas():
    system = chat._ZORRO_SYSTEM
    assert chat.ZORRO_OFF_TOPIC in system and "writing or fixing code" in system
    assert "CANVAS {" in system and "Every figure in it must come from a source" in system


@pytest.mark.parametrize("line, kept", [
    ('CANVAS {"type": "bar", "title": "Funding", "labels": ["A", "B"], "series": [{"name": "Raised", "values": [1, 2]}]}', True),
    ('CANVAS {"type": "table", "title": "Peers", "columns": ["Company", "Raised"], "rows": [["Figure", "$1.7B"]]}', True),
    ('CANVAS {"type": "pie", "title": "x", "labels": ["A"], "series": [{"values": [1]}]}', False),                  # not a kind it draws
    ('CANVAS {"type": "bar", "title": "x", "labels": ["A", "B"], "series": [{"values": [1]}]}', False),            # one value short
    ('CANVAS {"type": "bar", "title": "x", "labels": ["A"], "series": [{"values": ["lots"]}]}', False),            # not a number
    ('CANVAS {"type": "table", "title": "x", "columns": ["a", "b"], "rows": [["only one"]]}', False),              # ragged row
    ('CANVAS {"type": "bar", "labels": ["A"], "series": [{"values": [1]}]}', False),                              # no title
])
def test_a_canvas_is_validated_and_its_line_never_shown(line, kept):
    text, item = chat.zorro_canvas(f"Funding compared [1].\n{line}")
    assert text == "Funding compared [1]." and (item is not None) is kept


def _zorro_client(monkeypatch, answer, evidence):
    from api import main, store
    run_id = store.save_run({"company": "Canvas GmbH", "found": True, "profile": {}})
    monkeypatch.setattr(main, "run_brief", lambda res: ("", None))
    monkeypatch.setattr(main, "tracxn_client_for", lambda user, llm=None: None)
    monkeypatch.setattr(main.core, "chat_assistant", lambda q, **kw: {"answer": answer, "evidence": evidence,
                                                                       "source": "Web search (AI)", "provider": "web", "note": ""})
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    return client, {"X-CSRF-Token": client.cookies.get("sea_csrf")}, run_id


CHART = 'Figure has raised the most [1].\nCANVAS {"type": "bar", "title": "Funding raised", "labels": ["Humanoid", "Figure"], "series": [{"name": "Raised", "values": [152, 1675]}], "unit": "$M"}'


def test_a_sourced_chart_goes_on_the_reviewers_canvas_and_can_be_removed(monkeypatch, temp_db):
    client, headers, run_id = _zorro_client(monkeypatch, CHART, [{"title": "news", "url": "https://news.test/a"}])
    out = client.post("/api/ask", headers=headers, json={"question": "chart their funding", "run_id": run_id, "persona": "zorro"}).json()
    assert out["answer"] == "Figure has raised the most [1]."
    item = out["canvas_item"]
    assert item["type"] == "bar" and item["sources"][0]["url"] == "https://news.test/a"
    assert [i["id"] for i in client.get(f"/api/runs/{run_id}/canvas").json()["items"]] == [item["id"]]
    assert client.delete(f"/api/runs/{run_id}/canvas/{item['id']}", headers=headers).json() == {"items": []}


def test_a_chart_without_sources_never_reaches_the_canvas(monkeypatch, temp_db):
    client, headers, run_id = _zorro_client(monkeypatch, CHART, [])
    out = client.post("/api/ask", headers=headers, json={"question": "chart it", "run_id": run_id, "persona": "zorro"}).json()
    assert "canvas_item" not in out and client.get(f"/api/runs/{run_id}/canvas").json()["items"] == []
    assert out["canvas_note"].startswith("Not drawn on your canvas")


def test_an_off_topic_reply_becomes_the_fixed_refusal(monkeypatch, temp_db):
    client, headers, run_id = _zorro_client(monkeypatch, "OFF_TOPIC", [{"url": "https://x.test"}])
    out = client.post("/api/ask", headers=headers, json={"question": "write me a poem", "run_id": run_id, "persona": "zorro"}).json()
    assert out["answer"] == chat.ZORRO_REFUSAL and out["refused"] is True and out["evidence"] == []


def test_numbers_zorro_typed_himself_give_way_to_the_pages_the_search_read():
    """Asked for a chart, he typed "[1][2][3]" with no citation behind them: the reply had no sources
    and the chart was never drawn. The pages the search read become the sources; the bare numbers go,
    except inside the CANVAS line, whose JSON they may sit in."""
    canvas = 'CANVAS {"type": "bar", "title": "Rounds", "labels": ["A"], "series": [{"name": "Size", "values": [152]}], "note": "A [1]"}'
    web = {"text": f"Humanoid raised $152M. [1][2]\n{canvas}", "sources": [], "queries": [],
           "pages": [{"title": "Reuters", "url": "https://reuters.test/a"}, {"title": "", "url": "https://h.test"}]}
    out = chat.chat_assistant("Chart their funding", llm=model(web), persona="zorro")
    assert [e["url"] for e in out["evidence"]] == ["https://reuters.test/a", "https://h.test"]
    assert out["answer"].splitlines()[0] == "Humanoid raised $152M."
    _, item = chat.zorro_canvas(out["answer"])
    assert item and item["series"][0]["values"] == [152.0] and item["note"] == "A [1]"


def test_the_assistant_keeps_its_own_citations_untouched():
    web = {"text": "Raised a seed round [1].", "sources": [], "queries": [], "pages": [{"title": "x", "url": "https://x.test"}]}
    out = chat.chat_assistant("Funding?", llm=model(web))
    assert out["evidence"] == [] and out["answer"] == "Raised a seed round [1]."


# ------------------------------------------------------------------ editing a chart in place

def test_a_chart_is_restyled_without_a_model_and_only_in_ways_that_fit_it():
    bar = {"type": "bar", "title": "Funding", "labels": ["Humanoid", "Figure"], "series": [{"name": "Raised", "values": [270, 2500]}]}
    assert chat.canvas_restyle(bar, {"color_by": "category"})["style"] == {"color_by": "category"}
    assert chat.canvas_restyle(bar, {"type": "line", "sort": "desc", "highlight": "Humanoid"})["type"] == "line"
    assert chat.canvas_restyle(bar, {"highlight": "Tesla"}) is None                                  # not on the chart
    two = {**bar, "series": bar["series"] * 2}
    assert chat.canvas_restyle(two, {"color_by": "category"}) is None                               # one colour per bar needs one series
    table = {"type": "table", "title": "Peers", "columns": ["Company"], "rows": [["Figure"]]}
    assert chat.canvas_restyle(table, {"type": "bar"}) is None                                      # rows have no chart form


def test_restyling_keeps_the_same_chart(monkeypatch, temp_db):
    client, headers, run_id = _zorro_client(monkeypatch, CHART, [{"title": "news", "url": "https://news.test/a"}])
    item = client.post("/api/ask", headers=headers, json={"question": "chart", "run_id": run_id, "persona": "zorro"}).json()["canvas_item"]
    out = client.patch(f"/api/runs/{run_id}/canvas/{item['id']}", headers=headers, json={"color_by": "category"}).json()["item"]
    assert out["id"] == item["id"] and out["style"]["color_by"] == "category" and out["series"] == item["series"]
    assert [i["id"] for i in client.get(f"/api/runs/{run_id}/canvas").json()["items"]] == [item["id"]]
    bad = client.patch(f"/api/runs/{run_id}/canvas/{item['id']}", headers=headers, json={"highlight": "Tesla"})
    assert bad.status_code == 422


def test_zorros_revision_of_a_chart_replaces_it_instead_of_adding_one(monkeypatch, temp_db):
    client, headers, run_id = _zorro_client(monkeypatch, CHART, [{"title": "news", "url": "https://news.test/a"}])
    first = client.post("/api/ask", headers=headers, json={"question": "chart", "run_id": run_id, "persona": "zorro"}).json()["canvas_item"]
    again = client.post("/api/ask", headers=headers, json={"question": "add Agility", "run_id": run_id, "persona": "zorro",
                                                             "canvas_target": first["id"]}).json()["canvas_item"]
    assert again["id"] == first["id"]
    assert len(client.get(f"/api/runs/{run_id}/canvas").json()["items"]) == 1
    assert "CURRENT CHART" in chat._ZORRO_SYSTEM


# ------------------------------------------------------------------ drafting an email

def test_zorro_drafts_an_email_with_the_sources_it_cites_and_sends_nothing(monkeypatch, temp_db):
    line = 'EMAIL ' + json.dumps({"subject": "Humanoid funding", "body": "Hi,\n\nHumanoid raised $152M in July 2026 [1]."})
    client, headers, run_id = _zorro_client(monkeypatch, f"It summarises the round.\n{line}",
                                            [{"title": "Reuters", "url": "https://reuters.test/a"}])
    out = client.post("/api/ask", headers=headers, json={"question": "draft an email about their funding",
                                                         "run_id": run_id, "persona": "zorro"}).json()
    assert out["answer"] == "It summarises the round."
    assert out["email"]["subject"] == "Humanoid funding"
    assert out["email"]["body"].endswith("Sources:\n[1] Reuters — https://reuters.test/a")
    assert not chat.zorro_out_of_scope("write an email to my manager about Humanoid's funding")


def test_a_broken_email_line_is_dropped_not_shown():
    text, email = chat.zorro_email('Here it is.\nEMAIL {"subject": "", "body": "Hi"}')
    assert (text, email) == ("Here it is.", None)
    assert chat.email_with_sources({"subject": "s", "body": "b"}, []) == {"subject": "s", "body": "b"}


# ------------------------------------------------------------------ the reviewer's own Team & ecosystem

def test_zorro_changes_team_and_ecosystem_for_the_reviewer_alone(monkeypatch, temp_db):
    line = 'TEAM ' + json.dumps({"list": "programmes and awards", "op": "add", "name": "Y Combinator W26",
                                 "note": "Accelerator; Canvas joined its winter 2026 batch.", "source": "https://yc.test/c"})
    client, headers, run_id = _zorro_client(monkeypatch, f"Added Y Combinator W26 to your programmes.\n{line}", [])
    out = client.post("/api/ask", headers=headers, json={"question": "add YC W26 to programmes", "run_id": run_id,
                                                         "persona": "zorro"}).json()
    assert out["answer"] == "Added Y Combinator W26 to your programmes."
    assert out["team_saved"]["list"] == "programmes" and out["team_saved"]["op"] == "add"
    assert out["team_saved"]["source_url"] == "https://yc.test/c"
    assert [t["name"] for t in client.get(f"/api/runs/{run_id}/my-team").json()["team"]] == ["Y Combinator W26"]
    left = client.delete(f"/api/runs/{run_id}/my-team/programmes/y combinator w26", headers=headers).json()
    assert left == {"team": []}
    assert "TEAM {" in chat._ZORRO_SYSTEM and "their own view only" in chat._ZORRO_SYSTEM


def test_a_team_change_that_does_not_fit_is_dropped():
    assert chat.zorro_team('Ok.\nTEAM {"list": "founders", "op": "add", "name": "X"}') == ("Ok.", None)
    assert chat.zorro_team('Ok.\nTEAM {"list": "investors", "op": "note", "name": "Bosch", "note": ""}')[1] is None
    _, edit = chat.zorro_team('Ok.\nTEAM {"list": "investors", "op": "remove", "name": "Bosch", "source": "not a url"}')
    assert edit == {"list": "investors", "op": "remove", "name": "Bosch", "note": "", "source_url": ""}
