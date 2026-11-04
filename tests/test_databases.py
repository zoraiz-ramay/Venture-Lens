"""api/databases.py: the reference catalogs, searchable by any signed-in reviewer.

The applications are the sensitive one: an application's status, contact and referral are kept
out of Solve a Problem's results, and browsing the workbook must not become the way round that.
"""
import os
import pathlib
import sys
import tempfile

import pandas as pd
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from api import auth, databases, store  # noqa: E402
from api.main import app  # noqa: E402
from core import catalogs  # noqa: E402

APPS = pd.DataFrame([
    {"startup_id": 1, "company_name": "Sensei Labs", "status": "rejected", "contact_email": "ceo@sensei.example",
     "Referral": "Referred by Jane Roe", "short_description": "Anomaly detection",
     "Your pitch": "We detect anomalies in machine data before breakdowns.", "hq": "Munich, Germany", "website": "https://sensei.example"},
    {"startup_id": 2, "company_name": "VisionCo", "status": "accepted", "short_description": "",
     "Your pitch": "Camera inspection for machine lines.", "hq": "null, null", "website": "not a url"},
]).fillna("")
TOOLS = {"name": "siemens_tools", "available": True, "path": "siemens_tools.csv", "entries": [
    {"id": "tool:process-simulate", "name": "Process Simulate", "category": "Simulation", "division": "DI Software",
     "description": "Robot cell simulation and offline programming.", "url": "https://plm.example/ps"},
    {"id": "tool:teamcenter", "name": "Teamcenter", "category": "PLM", "division": "DI Software",
     "description": "Lifecycle management, including simulation data.", "url": ""},
]}


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(store, "DB_PATH", str(pathlib.Path(tempfile.mkdtemp()) / "runs.db"))
    monkeypatch.setattr(store, "_restore_from_s3", lambda: None)
    monkeypatch.setattr(store, "_upload_to_s3", lambda: None)
    monkeypatch.setattr(auth, "_seed_admins_from_file", lambda: frozenset())
    loaders = {"applications": lambda: catalogs.applications_catalog_from_df(APPS), "tools": lambda: TOOLS}
    monkeypatch.setattr(databases, "DATABASES", {k: (*v[:2], loaders.get(k, v[2]), *v[3:])
                                                  for k, v in databases.DATABASES.items()})
    c = TestClient(app)
    c.get("/api/auth/login", follow_redirects=False)
    return c


def test_signed_out_reviewers_cannot_browse(client):
    assert TestClient(app).get("/api/databases/tools").status_code == 401


def test_lists_every_database_with_its_size_and_source_file(client):
    body = client.get("/api/databases").json()
    by_id = {d["id"]: d for d in body["databases"]}
    assert set(by_id) == {"applications", "tools", "xcelerator", "needs"}
    assert by_id["tools"]["count"] == 2 and by_id["tools"]["source"] == "siemens_tools.csv"
    assert {d["id"] for d in body["live"]} == {"glassdollar", "tracxn"}


def test_every_word_must_match_and_a_title_match_comes_first(client):
    hits = client.get("/api/databases/tools", params={"q": "simulation"}).json()
    assert [e["title"] for e in hits["entries"]] == ["Process Simulate", "Teamcenter"]
    assert client.get("/api/databases/tools", params={"q": "teamcenter"}).json()["total"] == 1
    assert client.get("/api/databases/tools", params={"q": "robot lifecycle"}).json()["total"] == 0


def test_an_application_never_carries_its_status_contact_or_referral(client):
    entries = client.get("/api/databases/applications").json()["entries"]
    dumped = repr(entries)
    for secret in ("rejected", "accepted", "ceo@sensei.example", "Jane Roe"):
        assert secret not in dumped
    # And a search for one finds nothing, so it cannot be probed either.
    assert client.get("/api/databases/applications", params={"q": "rejected"}).json()["total"] == 0


def test_an_application_row_has_a_column_per_fact_each_naming_its_source(client):
    body = client.get("/api/databases/applications").json()
    columns = {c["key"]: c for c in body["columns"]}
    assert columns["stage"]["source"] == "Application" and columns["hq"] == {"key": "hq", "label": "HQ", "source": "GlassDollar profile"}
    sensei, vision = body["entries"]
    assert sensei["cells"]["hq"] == "Munich, Germany" and sensei["text"] == "Anomaly detection"
    assert sensei["url"] == "https://sensei.example" and sensei["evaluate"] == "Sensei Labs"
    # No short description: the pitch stands in, and an unknown HQ ("null, null") is an empty cell.
    assert vision["text"] == "Camera inspection for machine lines." and vision["cells"] == {}
    assert vision["url"] == ""


def test_the_full_pitch_is_searchable_even_where_the_row_shows_the_short_description(client):
    hits = client.get("/api/databases/applications", params={"q": "breakdowns"}).json()["entries"]
    assert [e["title"] for e in hits] == ["Sensei Labs"]


def test_pages_through_results_and_rejects_an_unknown_database(client):
    page = client.get("/api/databases/tools", params={"offset": 1, "limit": 1}).json()
    assert page["total"] == 2 and [e["title"] for e in page["entries"]] == ["Teamcenter"]
    assert client.get("/api/databases/nope").status_code == 404
