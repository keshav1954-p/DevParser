import json

from app import java, providers
from app.main import app
from fastapi.testclient import TestClient

client = TestClient(app)
source = """package demo;
import java.util.List;
interface I<T> { T read(); }
class Sample<T> implements I<T> {
    Sample() {}
    public T read(){ return null; }
    static void read(int value){ int result = 0; }
}"""


def post(route, code=source, **fields):
    return client.post(
        "/api/v1/" + route, json={"language": "java", "code": code, **fields}
    )


def test_java_structure():
    report = post("parse").json()["data"]
    assert report["statuses"] == {java.PARSER: "passed"}
    nodes = report["structure"]["nodes"]
    assert any(n["kind"] == "constructor_declaration" for n in nodes)
    assert any(n["interfaces"] == "implements I<T>" for n in nodes)
    methods = [n for n in nodes if n["method"] and n["name"] == "read"]
    assert len(methods) == 3
    assert methods[-1]["parameters"] == ["int value"]
    assert methods[-1]["parent"] == "Sample" and "static" in methods[-1]["modifiers"]


def test_real_pmd():
    report = post("analyze").json()["data"]
    assert report["statuses"]["pmd"] == "passed"
    assert {"UnnecessaryImport", "UnusedLocalVariable"} <= {
        f["rule_id"] for f in report["findings"]
    }
    assert report["language_metrics"]["methods"] == 4


def test_duplicates_and_timeout(monkeypatch):
    import subprocess

    def timeout(*args):
        raise subprocess.TimeoutExpired("java", 15)

    monkeypatch.setattr(java, "pmd", timeout)
    code = "class A { int a(){int x=1; return x;} int b(){int x=1; return x;} }"
    report = post("analyze", code).json()["data"]
    assert report["statuses"]["pmd"] == "timeout"
    assert report["findings"][0]["rule_id"] == "IdenticalBody"


def test_invalid_and_unsupported():
    assert post("analyze", "class Broken {").json()["data"]["statuses"] == {
        java.PARSER: "invalid",
        "pmd": "skipped",
    }
    assert post("analyze", analysis_types=["security"]).status_code == 422
    assert (
        post("parse?revision_id=00000000-0000-0000-0000-000000000001").status_code
        == 422
    )


def test_partial(monkeypatch, tmp_path):
    monkeypatch.setenv("PMD_HOME", str(tmp_path))
    assert post("analyze").json()["data"]["statuses"]["pmd"] == "failed"


def test_java_explain(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "fixture")
    monkeypatch.setenv("GEMINI_API_KEY", "fixture")
    monkeypatch.setattr(java, "pmd", lambda *_: [])

    def generate(provider, instructions, context, schema):
        assert "hidden-value" not in context
        assert json.loads(context)["static"]["language"] == "java"
        return json.dumps(
            {
                "purpose": "Example",
                "inputs": "None",
                "outputs": "None",
                "functions": [],
                "flow": [{"line": 1, "explanation": "Declare class"}],
                "concepts": [],
                "assumptions": [],
            }
        )

    monkeypatch.setattr(providers, "generate", generate)
    assert (
        post(
            "explain",
            'class X { String s="hidden-value"; } // hidden-value',
            provider="gemini",
            cloud_consent=True,
        ).status_code
        == 200
    )


def test_java_patch_and_validation(monkeypatch):
    monkeypatch.setattr(java, "pmd", lambda *_: [])
    code = "class A { int f(){return 1;} }"
    candidate = code.replace("1", "2")
    change = {
        "id": "one",
        "source": "ollama",
        "start": 1,
        "end": 1,
        "original": code,
        "replacement": candidate,
        "related": [],
        "description": "Test",
        "reason": "Fixture",
        "benefit": "Test",
        "risk": "high",
        "impact": "Changed result",
        "dependencies": [],
        "assumptions": [],
    }
    monkeypatch.setattr(
        providers, "generate", lambda *_: json.dumps({"changes": [change]})
    )
    plan = post("refactor", code, provider="ollama").json()["data"]
    assert plan["candidate"] == candidate
    result = post(
        "refactor/apply",
        code,
        revision=plan["revision"],
        changes=plan["changes"],
        accepted=["one"],
    )
    assert result.json()["data"]["validation"]["runtime"] == "not performed"
    assert (
        post("validate", code, candidate="class A {").json()["data"]["syntax"]
        == "invalid"
    )
