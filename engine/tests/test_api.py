from datetime import date

import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app

H = {"X-SX-Token": "test-token"}


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def test_health_is_public(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


@pytest.mark.parametrize("path", ["/system/info", "/system/stats", "/projects", "/activity", "/dashboard/summary"])
def test_token_required(client, path):
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"X-SX-Token": "wrong"}).status_code == 401


def test_system_info_is_real(client):
    info = client.get("/system/info", headers=H).json()
    assert info["cpu"]["threads"] >= 1
    assert info["ram_total_gb"] > 0
    assert isinstance(info["gpus"], list)


def test_live_stats(client):
    s = client.get("/system/stats", headers=H).json()
    assert 0 <= s["ram_percent"] <= 100
    assert s["disk"]["total_gb"] > 0


def test_project_lifecycle_and_activity(client):
    before = client.get("/dashboard/summary", headers=H).json()["projects"]
    r = client.post("/projects", json={"name": "বাংলা ক্যাপশন টেস্ট", "type": "captions"}, headers=H)
    assert r.status_code == 201
    p = r.json()
    assert p["name"] == "বাংলা ক্যাপশন টেস্ট"  # Bangla text survives the database round-trip
    assert p["status"] == "draft"

    r = client.patch(f"/projects/{p['id']}", json={"status": "completed"}, headers=H)
    assert r.json()["status"] == "completed"

    assert client.get("/dashboard/summary", headers=H).json()["projects"] == before + 1
    assert client.get("/projects", headers=H).json()[0]["id"] == p["id"]

    days = client.get("/activity?days=7", headers=H).json()
    assert len(days) == 7 and days[-1]["date"] == date.today().isoformat()
    assert days[-1]["count"] >= 2  # created + updated

    assert client.delete(f"/projects/{p['id']}", headers=H).status_code == 204
    assert client.delete(f"/projects/{p['id']}", headers=H).status_code == 404


def test_validation(client):
    assert client.post("/projects", json={"name": ""}, headers=H).status_code == 422
    assert client.post("/projects", json={"name": "x", "type": "hack"}, headers=H).status_code == 422
