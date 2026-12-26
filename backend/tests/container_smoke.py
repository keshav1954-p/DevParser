"""Run with docker run -i ... python - < backend/tests/container_smoke.py."""
from app import indexing
from app.main import health

assert health().success
fixtures = {
    "python": ("import os", {"ast", "ruff", "bandit", "radon"}, "F401"),
    "java": ("import java.util.List; class A {}", {"tree-sitter-java", "pmd"}, "UnnecessaryImport"),
    "javascript": ("const unused = 1;", {"typescript", "eslint"}, "no-unused-vars"),
    "typescript": ('const count: number = "bad";', {"typescript", "eslint", "tsc"}, "TS2322"),
}
for language, (code, tools, expected) in fixtures.items():
    row = indexing.inspect_file({"language": language, "path": "fixture", "code": code}, full=True)
    print(language, row["statuses"], flush=True)
    assert row["statuses"] == dict.fromkeys(tools, "passed")
    assert expected in {f["rule_id"] for f in row["findings"]}
