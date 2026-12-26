from uuid import uuid4

import httpx
import pytest
from app import access, refactor
from app.main import app
from fastapi.testclient import TestClient

client = TestClient(app)
base = "/api/v1/"


@pytest.fixture
def account(monkeypatch):
    user = access.Account(uuid4(), "never-log-me")
    calls = []

    def database(self, path, method="GET", body=None, **params):
        calls.append((path, body))
        if path == "preferences":
            return [{"save_history": False, "cloud_processing_consent": False}]
        if path == "revisions":
            return [
                {
                    "id": str(uuid4()),
                    "workspace_id": str(uuid4()),
                    "source_code": "x=1",
                    "source_hash": refactor.revision("x=1"),
                }
            ]
        return []

    monkeypatch.setattr(access.Account, "db", database)
    app.dependency_overrides[access.authenticate] = lambda: user
    yield calls
    app.dependency_overrides.clear()


def test_public_health_only():
    assert client.get(base + "health").status_code == 200
    for path in (
        "preferences",
        "users/me",
        "workspaces",
        "history",
        "usage",
        "providers",
    ):
        assert client.get(base + path).status_code == 401
    assert client.post(base + "analyze", json={"code": "x=1"}).status_code == 401


@pytest.mark.parametrize(
    "filename,raw,status",
    [
        ("main.py", b"print(1)", 200),
        ("main.txt", b"test", 422),
        ("../bad.py", b"x", 422),
        ("bad.py", b"\xff", 422),
        ("bad.py", b"a\x00b", 422),
        ("a.py", b"a" * 65537, 413),
    ],
)
def test_upload(account, filename, raw, status):
    result = client.post(base + "upload", params={"filename": filename}, content=raw)
    assert result.status_code == status
    assert all(path == "usage_events" for path, _ in account)


def test_private_run(account, caplog):
    url = base + "parse?revision_id=" + str(uuid4())
    assert client.post(url, json={"code": "x=1"}).status_code == 200
    assert not any(path == "runs" for path, _ in account)
    assert client.post(url, json={"code": "x=2"}).status_code == 409
    assert (
        client.post(url + "&save_history=true", json={"code": "x=1"}).status_code == 200
    )
    assert any(path == "runs" for path, _ in account)
    assert "x=1" not in caplog.text and "never-log-me" not in caplog.text


def test_cloud_blocked(account):
    result = client.post(
        base + "explain",
        json={"provider": "gemini", "code": "x=1", "cloud_consent": True},
    )
    assert result.status_code == 403


def test_quota(account, monkeypatch):
    monkeypatch.setitem(access.LIMITS, "upload", 1)
    for status in (200, 429):
        assert (
            client.post(base + "upload?filename=a.py", content=b"x=1").status_code
            == status
        )


def test_unavailable(monkeypatch):
    def offline(*args, **kwargs):
        raise httpx.ConnectError("internal")

    monkeypatch.setattr(httpx, "request", offline)
    with pytest.raises(access.HTTPException) as error:
        access.Account(uuid4(), "secret").db("workspaces")
    assert error.value.status_code == 503


def test_ownership_field_rejected(account):
    assert (
        client.patch(
            base + "workspaces/" + str(uuid4()), json={"user_id": str(uuid4())}
        ).status_code
        == 422
    )


def test_language_catalog_requires_authentication():
    assert client.get("/api/v1/languages").status_code == 401
