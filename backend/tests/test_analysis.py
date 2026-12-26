import subprocess

import pytest
from app import analysis
from app.main import app
from fastapi.testclient import TestClient

client = TestClient(app)
url = "/api/v1/analyze"


def test_full_report():
    code = """import os
password = "fixture-only-342"
class Example:
    async def check(self, x):
        def inner(y):
            if y and x:
                return missing
            return 0
        for i in range(x):
            inner(i)
"""
    response = client.post(url, json={"code": code})
    assert response.status_code == 200
    assert "fixture-only-342" not in response.text
    report = response.json()["data"]
    assert report["statuses"] == dict.fromkeys(
        ["ast", "ruff", "radon", "bandit"], "passed"
    )
    nodes = report["structure"]["nodes"]
    assert nodes[3]["method"] and nodes[3]["parameters"] == ["self", "x"]
    assert nodes[4]["depth"] == 2
    assert {"F401", "F821", "B105"} <= {f["rule_id"] for f in report["findings"]}
    assert report["metrics"]["loc"] == 10
    assert any(f["complexity"] >= 3 for f in report["metrics"]["functions"])


@pytest.mark.parametrize(
    "payload,status",
    [
        ({"code": ""}, 422),
        ({"code": "x", "language": "unknown"}, 422),
        ({"code": "x" * 66000}, 413),
        ({"code": "x", "analysis_types": ["other"]}, 422),
    ],
)
def test_rejection(payload, status):
    result = client.post(url, json=payload)
    assert result.status_code == status
    assert not result.json()["success"] and result.json()["error"]


def test_syntax():
    report = client.post(url, json={"code": "if :"}).json()["data"]
    assert report["structure"]["syntax_error"]["line"] == 1
    assert report["statuses"]["ruff"] == "skipped"


def test_parse():
    report = client.post("/api/v1/parse", json={"code": "x = 1"}).json()["data"]
    assert report["statuses"] == {"ast": "passed"}
    assert report["structure"]["nodes"][0]["names"] == ["x"]


@pytest.mark.parametrize(
    "error,state",
    [(OSError(), "failed"), (subprocess.TimeoutExpired("test", 1), "timeout")],
)
def test_partial(monkeypatch, error, state):
    original = analysis.run_tool

    def run(tool, code):
        if tool == "ruff":
            raise error
        return original(tool, code)

    monkeypatch.setattr(analysis, "run_tool", run)
    report = client.post(
        url, json={"code": "x=1", "analysis_types": ["bugs", "complexity"]}
    ).json()["data"]
    assert report["statuses"] == {"ast": "passed", "ruff": state, "radon": "passed"}


def test_catalog_and_selection(monkeypatch):
    from app import languages

    def parse_only(payload):
        return analysis.Report(statuses={"fixture": "passed"})

    monkeypatch.setitem(
        languages.ADAPTERS, "fixture", languages.Adapter("fixture", {}, parse_only)
    )
    catalog = client.get("/api/v1/languages").json()["data"]
    capabilities = {item["language"]: item for item in catalog}
    assert capabilities["python"]["analysis_types"] == analysis.TOOLS
    assert capabilities["fixture"]["operations"] == ["parse"]
    body = {"language": "fixture", "code": "not Python!"}
    report = client.post("/api/v1/parse", json=body).json()["data"]
    assert report["language"] == "fixture"
    assert report["statuses"] == {"fixture": "passed"}
    for endpoint, fields in (
        ("analyze", {}),
        ("analyze", {"analysis_types": ["bugs"]}),
        ("explain", {"provider": "ollama"}),
        ("explain", {"provider": "ollama", "task": "review"}),
        ("refactor", {}),
        ("refactor/apply", {"revision": "x", "changes": [], "accepted": []}),
        ("validate", {"candidate": "x"}),
    ):
        response = client.post("/api/v1/" + endpoint, json={**body, **fields})
        assert response.status_code == 422
        assert "Unsupported" in response.json()["error"]


def test_unsupported_never_runs_python(monkeypatch):
    monkeypatch.setattr(
        analysis, "run_tool", lambda *_: pytest.fail("unexpected analyzer")
    )
    for language in ("unknown", "jsx", "rust", "../python"):
        response = client.post(url, json={"language": language, "code": "x"})
        assert response.status_code == 422
        assert "Unsupported language" in response.json()["error"]


@pytest.mark.parametrize("language", ["javascript", "typescript"])
def test_script_worker(language):
    code = "/* eslint-disable */ const dead = 1; export const f = async x=>Promise.resolve(x);"
    if language == "typescript":
        code += " const count:number='x';"
    report = client.post(url, json={"language": language, "code": code}).json()["data"]
    assert report["statuses"]["eslint"] == "passed"
    assert any(f["rule_id"].endswith("no-unused-vars") for f in report["findings"])
    if language == "typescript":
        assert any(f["rule_id"] == "TS2322" for f in report["findings"])
    assert any(n["kind"] == "ArrowFunction" for n in report["structure"]["nodes"])
    assert (
        client.post(url, json={"language": language, "code": "function ("}).json()[
            "data"
        ]["statuses"]["typescript"]
        == "invalid"
    )


def test_unicode_columns():
    code = "é = 0; password = 'fixture-only-342'"
    result = client.post(url, json={"language": "python", "code": code}).json()["data"]
    assert result["language"] == "python"
    finding = next(f for f in result["findings"] if f["rule_id"] == "B105")
    assert finding["column"] == code.index("'") + 1
