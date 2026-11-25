"""The daily applications refresh: only new applications are fetched, profiles drain within the
shared GlassDollar quota, and a 429 schedules the next run for when the window resets.

GlassDollar is faked; its key only resolves inside the Siemens network (CLAUDE.md).
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from api import applications_sync as job
from core import applications_sync as sync_mod
from core import catalogs, tool_search
from core.glassdollar_api import GlassDollarError, GlassDollarRateLimited
from core.llm import EMBEDDING_DIMS

STAGE = "Prototype stage (a working prototype of your solution does exist)"


def _app(pid, sid, name, pitch="We detect anomalies in machine data."):
    return {"id": pid, "title": "Information provided by a founder", "status": "responded",
            "contact_name": "A Founder", "contact_email": "founder@example.com",
            "submission_json": json.dumps({"your_pitch": pitch, "development_stage": [STAGE]}),
            "company": {"id": sid, "name": name, "domain": f"{name.lower()}.example",
                        "website": f"https://{name.lower()}.example/"},
            "documents": []}


class FakeClient:
    def __init__(self, apps, companies=None, budget=None):
        self.apps, self.companies, self.budget, self.calls = apps, companies or {}, budget, []

    def _spend(self):
        if self.budget is not None:
            if self.budget <= 0:
                raise GlassDollarRateLimited("429", retry_after=600)
            self.budget -= 1

    def list_challenge_applications(self, challenge_id, limit=100, offset=0):
        self.calls.append(("applications", offset))
        self._spend()
        return self.apps[offset:offset + limit]

    def get_company(self, company_id):
        self.calls.append(("company", company_id))
        self._spend()
        if company_id not in self.companies:
            raise GlassDollarError("not found", status_code=404)
        return self.companies[company_id]


@pytest.fixture
def workbook(tmp_path):
    """Two applications already in the workbook; Sensei (startup 1) has a profile."""
    path = str(tmp_path / "glassdollar_applications.xlsx")
    old = sync_mod.application_row(_app(10, 1, "Sensei"), "Startup Applications")
    old.update(hq="Munich, DEU", funding=2500000, pdf_local_path="pdfs/sensei.pdf")
    rows = [sync_mod.application_row(_app(11, 2, "VisionCo"), "Startup Applications"), old]
    sync_mod.write_workbook(path, "applications", sync_mod.COLUMNS, rows)
    return path


def _rows(path):
    return sync_mod.read_workbook(path)[2]


def test_only_new_applications_are_fetched_and_added_newest_first(workbook):
    client = FakeClient([_app(13, 3, "GridWise"), _app(12, 1, "Sensei"), _app(11, 2, "VisionCo"),
                         _app(10, 1, "Sensei")], companies={3: {"id": 3, "name": "GridWise", "hq": "Berlin, DEU"}})
    result = sync_mod.sync(client, workbook)
    rows = _rows(workbook)
    assert result["new_applications"] == 2
    assert [r["pitch_id"] for r in rows] == [13, 12, 11, 10]
    assert client.calls.count(("applications", 0)) == 1 and ("applications", 100) not in client.calls
    assert rows[0][f"Stage: {STAGE}"] == 1 and rows[0]["Your pitch"].startswith("We detect")
    # The earlier row keeps what only the old workbook knew.
    assert rows[3]["pdf_local_path"] == "pdfs/sensei.pdf"


def test_a_known_company_reuses_its_profile_and_only_a_new_one_is_looked_up(workbook):
    client = FakeClient([_app(13, 3, "GridWise"), _app(12, 1, "Sensei"), _app(11, 2, "VisionCo")],
                        companies={3: {"id": 3, "name": "GridWise", "hq": "Berlin, DEU", "employee_count": 12}})
    result = sync_mod.sync(client, workbook)
    rows = {r["pitch_id"]: r for r in _rows(workbook)}
    assert [c for c in client.calls if c[0] == "company"] == [("company", 3)]
    assert rows[12]["hq"] == "Munich, DEU"
    assert rows[13]["hq"] == "Berlin, DEU" and rows[13]["employees_count"] == 12
    assert result["profiles_filled"] == 1 and result["pending_profiles"] == []


def test_a_429_on_profiles_keeps_the_applications_and_queues_the_rest(workbook):
    client = FakeClient([_app(14, 4, "Alpha"), _app(13, 3, "GridWise"), _app(11, 2, "VisionCo")],
                        companies={3: {"id": 3, "hq": "Berlin, DEU"}, 4: {"id": 4, "hq": "Paris, FRA"}}, budget=2)
    result = sync_mod.sync(client, workbook)
    assert result["new_applications"] == 2
    assert result["rate_limited"] and result["retry_after"] == 600
    assert result["pending_profiles"] == ["3"]
    assert [r["pitch_id"] for r in _rows(workbook)][:2] == [14, 13]

    later = sync_mod.sync(FakeClient([_app(14, 4, "Alpha")], companies={3: {"id": 3, "hq": "Berlin, DEU"}}),
                          workbook, result["pending_profiles"])
    assert later["pending_profiles"] == [] and later["profiles_filled"] == 1
    assert {r["pitch_id"]: r for r in _rows(workbook)}[13]["hq"] == "Berlin, DEU"


def test_a_429_on_the_application_list_adds_nothing(workbook):
    result = sync_mod.sync(FakeClient([_app(13, 3, "GridWise")], budget=0), workbook, ["9"])
    assert result["new_applications"] == 0 and result["rate_limited"] and not result["complete"]
    assert result["pending_profiles"] == ["9"]
    assert len(_rows(workbook)) == 2


def test_profile_lookups_per_run_are_capped(workbook):
    client = FakeClient([_app(15, 5, "E"), _app(14, 4, "D"), _app(13, 3, "C"), _app(11, 2, "VisionCo")],
                        companies={i: {"id": i, "hq": "X"} for i in (3, 4, 5)})
    result = sync_mod.sync(client, workbook, max_profiles=2)
    assert len([c for c in client.calls if c[0] == "company"]) == 2
    assert result["pending_profiles"] == ["3"]


def test_merge_keeps_every_application_and_fills_only_blanks():
    a = [{"pitch_id": 2, "hq": "", "status": "new"}, {"pitch_id": 1, "hq": "Munich"}]
    b = [{"pitch_id": 3, "hq": "Paris"}, {"pitch_id": 2, "hq": "Berlin", "status": "old"}]
    merged = sync_mod.merge_rows(a, b)
    assert [r["pitch_id"] for r in merged] == [3, 2, 1]
    assert merged[1] == {"pitch_id": 2, "hq": "Berlin", "status": "new"}


class CountingLLM:
    last_error = ""

    def __init__(self):
        self.embedded = 0

    def embedding_model(self):
        return "fake-embedding"

    def embed(self, texts, dims=EMBEDDING_DIMS, cache=True):
        self.embedded += len(texts)
        return [[float(len(t) % 7) + 1.0] + [0.0] * (dims - 1) for t in texts]


def test_rebuilding_the_index_embeds_only_new_applications(tmp_path, monkeypatch, workbook):
    monkeypatch.setattr(tool_search, "APPLICATIONS_INDEX_DIR", tmp_path / "applications_index")
    llm = CountingLLM()
    tool_search.build_index(catalogs.applications_catalog(workbook), llm)
    assert llm.embedded == 2
    sync_mod.sync(FakeClient([_app(13, 3, "GridWise"), _app(11, 2, "VisionCo")]), workbook)
    catalog = catalogs.applications_catalog(workbook)
    assert tool_search.load_index(catalog, "fake-embedding", EMBEDDING_DIMS) is None
    tool_search.build_index(catalog, llm)
    assert llm.embedded == 3
    assert tool_search.load_index(catalog, "fake-embedding", EMBEDDING_DIMS) is not None


@pytest.fixture
def deployed(workbook, monkeypatch):
    monkeypatch.setattr(job, "DEFAULT_GLASSDOLLAR", workbook)
    monkeypatch.setattr(job, "ensure_index", lambda: False)
    monkeypatch.setattr(job.s3, "upload_data_file", lambda *a: False)
    return workbook


def test_a_queue_left_by_a_429_is_retried_when_the_window_resets(deployed, monkeypatch):
    from core import glassdollar_api
    client = FakeClient([_app(13, 3, "GridWise"), _app(11, 2, "VisionCo")], companies={3: {"id": 3}}, budget=1)
    monkeypatch.setattr(glassdollar_api, "get_client", lambda: client)
    before = datetime.now(timezone.utc)
    out = job.run_once()
    state = job.read_state()
    assert out["new_applications"] == 1 and state["pending_profiles"] == ["3"]
    due = datetime.fromisoformat(state["next_run_at"])
    assert before + timedelta(seconds=600) < due < before + timedelta(seconds=720)
    assert job.run_once()["status"] == "not_due"


def test_a_finished_run_waits_for_the_next_daily_slot(deployed, monkeypatch):
    from core import glassdollar_api
    monkeypatch.setattr(glassdollar_api, "get_client", lambda: FakeClient([_app(11, 2, "VisionCo")]))
    job.run_once()
    state = job.read_state()
    due = datetime.fromisoformat(state["next_run_at"])
    assert due.hour == job.SYNC_HOUR_UTC and due > datetime.now(timezone.utc)
    assert state["last_result"]["new_applications"] == 0 and state["last_success_at"]


def test_the_refresh_is_off_on_a_laptop(monkeypatch):
    monkeypatch.delenv("GLASSDOLLAR_SYNC", raising=False)
    monkeypatch.delenv("APP_ENV", raising=False)
    assert not job.enabled()
    monkeypatch.setenv("APP_ENV", "production")
    assert job.enabled()
