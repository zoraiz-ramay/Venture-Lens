"""Tracxn market questions: tool choice, argument mapping, Tracxn's own total. No live calls."""
import json
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from core.tracxn import TracxnClient, TracxnError, _total_from_payload

SIMPLE = {"name": "search_companies", "description": "Search companies by keyword",
          "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}},
                          "required": ["query"]}}
FILTERED = {"name": "filter_companies", "description": "Filter companies by sector, country and stage",
            "inputSchema": {"type": "object", "properties": {
                "keywords": {"type": "array", "items": {"type": "string"}},
                "countries": {"type": "array", "items": {"type": "string"}},
                "foundedYearFrom": {"type": "integer"},
                "pageSize": {"type": "integer", "maximum": 25}},
                "required": ["keywords"], "additionalProperties": False}}
WRITER = {"name": "create_company_list", "description": "Create a list of companies from a search",
          "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}}

PLAN = {"intent": "count", "topic": "quantum computing", "topic_terms": ["quantum", "qubit"],
        "filters": {"countries": ["Germany"], "stages": [], "founded_from": 2018, "founded_to": None}}


def records(n):
    return [{"name": f"Q{i}", "description": "Quantum computing hardware"} for i in range(n)]


def client_with(tools, *calls, llm=None):
    """A client whose MCP server advertises `tools` and answers tools/call with `calls` in turn."""
    client = TracxnClient("never-log-this", llm=llm)
    rpc = Mock(side_effect=[{"protocolVersion": "2025-03-26"}, {}, {"tools": tools}, *calls])
    client._rpc = rpc
    return client, rpc


def tool_calls(rpc):
    return [c.args[1] for c in rpc.call_args_list if c.args[0] == "tools/call"]


def test_structured_tool_is_preferred_and_carries_the_filters():
    client, rpc = client_with([SIMPLE, FILTERED],
                              {"structuredContent": {"total": 312, "companies": records(3)}})
    result = client.market_query(PLAN, limit=50)
    assert result["tool"] == "filter_companies"
    # Topic terms, country and founding year all reach Tracxn; the page size respects the maximum.
    assert result["arguments"] == {"keywords": ["quantum", "qubit"], "countries": ["Germany"],
                                   "foundedYearFrom": 2018, "pageSize": 25}
    assert result["unmapped"] == []
    assert result["total"] == 312 and len(result["companies"]) == 3
    assert tool_calls(rpc) == [{"name": "filter_companies", "arguments": result["arguments"]}]


def test_unmatched_schema_uses_one_bounded_model_call_and_validates_it():
    odd = {"name": "company_finder", "description": "Find companies",
           "inputSchema": {"type": "object", "properties": {
               "sectorText": {"type": "string"}, "hqCountry": {"type": "string"},
               "fundingStage": {"type": "string", "enum": ["Seed", "Series A"]}},
               "required": ["sectorText"]}}
    llm = Mock(available=True)
    llm.complete.return_value = json.dumps({"arguments": {"sectorText": "quantum computing", "hqCountry": "Germany"},
                                            "omitted": ["founded_from"]})
    llm.parse_json.side_effect = json.loads
    client, rpc = client_with([odd], {"structuredContent": {"companies": records(2)}}, llm=llm)
    result = client.market_query(PLAN)
    assert llm.complete.call_count == 1
    assert llm.complete.call_args.kwargs == {"max_tokens": 700, "reasoning": "none"}
    assert result["arguments"] == {"sectorText": "quantum computing", "hqCountry": "Germany"}
    assert result["unmapped"] == ["founded_from"]
    assert result["total"] is None


def test_invalid_structured_arguments_fall_back_to_the_simple_query_tool():
    llm = Mock(available=True)
    # A wrong type for "keywords": rejected by the schema before anything is sent.
    llm.complete.return_value = json.dumps({"arguments": {"keywords": "quantum", "countries": "Germany"}})
    llm.parse_json.side_effect = json.loads
    stage_plan = {**PLAN, "filters": {**PLAN["filters"], "stages": ["growth"]}}
    client, rpc = client_with([FILTERED, SIMPLE], {"content": [{"type": "text", "text": json.dumps(
        {"results": records(4), "meta": {"totalCount": 40}})}]}, llm=llm)
    result = client.market_query(stage_plan)
    assert result["tool"] == "search_companies"
    assert result["arguments"] == {"query": "quantum computing"}
    # The fallback asked for the topic alone, and says so, so the caller cannot present its
    # total as the answer to the filtered question.
    assert set(result["unmapped"]) == {"countries", "stages", "founded_from"}
    assert result["total"] == 40
    assert tool_calls(rpc) == [{"name": "search_companies", "arguments": {"query": "quantum computing"}}]


def test_simple_tool_alone_answers_a_topic_question_without_a_model():
    llm = Mock(available=True)
    client, rpc = client_with([SIMPLE], {"structuredContent": {"companies": records(1)}}, llm=llm)
    result = client.market_query({"topic": "quantum computing", "filters": {}})
    llm.complete.assert_not_called()
    assert result["arguments"] == {"query": "quantum computing"} and result["unmapped"] == []


@pytest.mark.parametrize("payload, total", [
    ({"total": 312, "companies": []}, 312),
    ({"totalCount": "88", "items": []}, 88),
    ({"total_count": 7}, 7),
    ({"totalResults": 15}, 15),
    ({"hits": {"total": {"value": 1200, "relation": "eq"}, "hits": []}}, 1200),
    ({"hits": {"total": 64}}, 64),
    ({"meta": {"total": 51}, "data": []}, 51),
    ({"data": {"pagination": {"total": 9}, "companies": []}}, 9),
    ({"count": 5, "companies": []}, 5),
    ([{"type": "text", "text": json.dumps({"pagination": {"total": 230}})}], 230),
])
def test_total_is_read_from_the_shapes_search_apis_use(payload, total):
    assert _total_from_payload(payload) == total


@pytest.mark.parametrize("payload", [
    {"companies": [{"name": "A", "total": 5_000_000}]},          # a record's funding, not a count
    [{"type": "text", "text": "Tracxn tracks about 300 quantum startups"}],  # prose is never parsed
    {"total": True}, {"total": "many"}, {}, [],
])
def test_total_is_none_when_tracxn_did_not_state_one(payload):
    assert _total_from_payload(payload) is None


def test_total_is_never_smaller_than_the_companies_returned():
    # "count" here is the page, not the match; a figure below what is in hand is not a total.
    client, _ = client_with([SIMPLE], {"structuredContent": {"count": 2, "companies": records(6)}})
    result = client.market_query({"topic": "quantum", "filters": {}})
    assert len(result["companies"]) == 6 and result["total"] is None
    assert _total_from_payload({"count": 3, "meta": {"total": 90}}, at_least=6) == 90


def test_non_read_only_tools_are_never_called():
    flagged = {**FILTERED, "annotations": {"readOnlyHint": False}}
    client, rpc = client_with([WRITER, flagged])
    with pytest.raises(TracxnError):
        client.market_query(PLAN)
    assert tool_calls(rpc) == []


def test_session_is_closed_even_when_the_query_fails():
    client, _ = client_with([])
    client._close = Mock()
    with pytest.raises(TracxnError):
        client.market_query(PLAN)
    client._close.assert_called_once()


def test_list_tools_returns_schemas_with_a_read_only_flag():
    long = {**SIMPLE, "description": "x" * 900}
    client, rpc = client_with([long, WRITER])
    client._close = Mock()
    tools = client.list_tools()
    assert [t["name"] for t in tools] == ["search_companies", "create_company_list"]
    assert [t["read_only"] for t in tools] == [True, False]
    assert len(tools[0]["description"]) == 400
    assert tools[0]["inputSchema"] == SIMPLE["inputSchema"]
    assert set(tools[0]) == {"name", "description", "read_only", "inputSchema"}
    assert tool_calls(rpc) == []
    client._close.assert_called_once()


def test_tool_catalog_endpoint_requires_the_reviewers_own_connection():
    from api import main
    client = TestClient(main.app)
    client.get("/api/auth/login", follow_redirects=False)
    client.delete("/api/integrations/tracxn", headers={"X-CSRF-Token": client.cookies.get("sea_csrf")})
    response = client.get("/api/integrations/tracxn/tools")
    assert response.status_code == 409
    assert "not connected" in response.json()["detail"]


def test_tool_catalog_endpoint_returns_the_catalog(monkeypatch):
    from api import tracxn
    from api.auth import Principal
    fake = Mock(); fake.list_tools.return_value = [{"name": "search_companies"}]
    monkeypatch.setattr(tracxn, "client_for", lambda user: fake)
    reviewer = Principal(oid="cat", name="cat", upn="cat@x", email="cat@x", tid="test")
    assert tracxn.tools(reviewer) == {"tools": [{"name": "search_companies"}]}
    fake.list_tools.side_effect = TracxnError("Tracxn is unavailable; reconnect or try again later")
    with pytest.raises(Exception) as exc:
        tracxn.tools(reviewer)
    assert exc.value.status_code == 502
