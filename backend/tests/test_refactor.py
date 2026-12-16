import json

import pytest
from app import providers, refactor
from app.main import app
from fastapi.testclient import TestClient

client = TestClient(app)
url = "/api/v1/refactor"
source = "import os\nimport sys\nprint(1)\n"


def test_partial():
    data = client.post(url, json={"code": source}).json()["data"]
    assert data["candidate"] == "print(1)\n"
    assert "-import os" in data["diff"]
    assert len(data["validation"]["resolved"]) == 2
    payload = {
        "revision": data["revision"],
        "code": source,
        "accepted": ["ruff-1"],
        "changes": data["changes"],
    }
    partial = client.post(url + "/apply", json=payload).json()["data"]
    assert partial["candidate"] == "import os\nprint(1)\n"
    assert partial["validation"]["after"]["ruff"] == 1
    payload["code"] += "x=1"
    assert client.post(url + "/apply", json=payload).status_code == 409


def test_groups():
    changes = refactor.safe_changes(refactor.PlanRequest(code=source))
    changes[1].dependencies = ["ruff-0"]
    req = refactor.Apply(
        code=source,
        revision=refactor.revision(source),
        changes=changes,
        accepted=["ruff-1"],
    )
    with pytest.raises(ValueError):
        refactor.reconstruct(req)
    req.accepted = ["ruff-0", "ruff-1"]
    assert refactor.reconstruct(req) == "print(1)\n"
    changes[1].start = 1
    with pytest.raises(ValueError):
        refactor.reconstruct(req)


def test_validation():
    code = "def f(x=1):\n    return x\n"
    candidate = "async def f(x=2):\n    password='fixture'\n    raise ValueError()\n"
    data = client.post(
        "/api/v1/validate", json={"code": code, "candidate": candidate}
    ).json()["data"]
    assert {"interfaces", "exceptions", "returns"} <= set(data["risks"])
    assert any("B105" in item for item in data["introduced"])
    assert data["runtime"] == "not performed"
    assert refactor.validate(code, "if :").status == "syntax failed"


@pytest.mark.parametrize(
    "code,replacement",
    [
        ("value=1\nprint(value)", "print(1)"),
        ("if a:\n    if b:\n        work()", "if a and b:\n    work()"),
        ("if ok:\n    result=True\nelse:\n    result=False", "result=bool(ok)"),
        ("if x: print(x)", "if x:\n    print(x)"),
        ("mean=sum(xs)/len(xs)", "mean=sum(xs)/len(xs) if xs else None"),
    ],
)
def test_localized_ai(monkeypatch, code, replacement):
    change = {
        "id": "review",
        "related": [],
        "start": 1,
        "end": len(code.splitlines()),
        "original": code,
        "replacement": replacement,
        "description": "Simplify example",
        "reason": "Improve clarity",
        "benefit": "Readable logic",
        "risk": "medium",
        "impact": "Check behavior",
        "source": "ollama",
        "dependencies": [],
        "assumptions": [],
    }

    def generate(provider, instructions, context, schema):
        assert json.loads(context)["static"]["statuses"]["ast"] == "passed"
        return json.dumps({"changes": [change]})

    monkeypatch.setattr(providers, "generate", generate)
    data = client.post(url, json={"code": code, "provider": "ollama"}).json()["data"]
    assert data["candidate"] == replacement
    assert data["validation"]["syntax"] == "passed"
    change["original"] = "wrong"
    with pytest.raises(ValueError):
        refactor.reconstruct(
            refactor.Apply(
                code=code,
                revision=data["revision"],
                changes=[change],
                accepted=["review"],
            )
        )


@pytest.mark.parametrize("timeout", [True, False])
def test_provider_failure(monkeypatch, timeout):
    def fail(*args):
        if timeout:
            raise providers.ProviderError(504, "ollama timed out")
        return "{"

    monkeypatch.setattr(providers, "generate", fail)
    data = client.post(
        url, json={"code": "import os\nprint(1)", "provider": "ollama"}
    ).json()["data"]
    assert data["warnings"] and data["candidate"] == "print(1)"


def test_invalid_apply_and_selection():
    data = client.post(
        url, json={"code": source, "mode": "conservative", "selected": ["ruff-0"]}
    ).json()["data"]
    assert data["candidate"] == "import sys\nprint(1)\n"
    data["changes"][0]["replacement"] = "if :\n"
    response = client.post(
        url + "/apply",
        json={
            "code": source,
            "revision": data["revision"],
            "changes": data["changes"],
            "accepted": ["ruff-0"],
        },
    )
    assert response.status_code == 422
    assert response.json()["data"]["status"] == "syntax failed"
