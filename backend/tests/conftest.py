from uuid import UUID

import pytest
from app import access
from app.main import app


@pytest.fixture(autouse=True)
def isolated_identity(request, monkeypatch):
    if request.module.__name__.split(".")[-1] not in {
        "test_analysis",
        "test_java",
        "test_refactor",
        "test_ai",
        "test_health",
    }:
        yield
        return
    monkeypatch.setattr(
        access.Account,
        "db",
        lambda *args, **kwargs: [{"cloud_processing_consent": True}],
    )
    monkeypatch.setattr(access, "windows", {})
    app.dependency_overrides[access.authenticate] = lambda: access.Account(
        UUID(int=1), "fixture"
    )
    yield
    app.dependency_overrides.clear()
