import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

TOOLS = {"bugs": "ruff", "complexity": "radon", "security": "bandit"}
LIMIT = BoundedSemaphore(3)
PYTHON = [sys.executable, "-I", "-X", "utf8"]
WORKER = str(Path(__file__).with_name("worker.py").resolve())


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: str = Field(default="python", min_length=1, max_length=32)
    code: str = Field(min_length=1, max_length=32000)

    @field_validator("code")
    @classmethod
    def valid(cls, code: str) -> str:
        if not code.strip() or "\x00" in code:
            raise ValueError("Invalid source")
        return code


class Request(Source):
    analysis_types: list[str] = Field(
        default_factory=lambda: list(TOOLS), min_length=1, max_length=16
    )


class Node(BaseModel):
    kind: str
    parent: str | None = None
    column: int | None = None
    end_column: int | None = None
    type: str | None = None
    type_parameters: str | None = None
    superclass: str | None = None
    interfaces: str | None = None
    modifiers: list[str] | None = None
    line: int
    end_line: int
    depth: int
    name: str | None = None
    names: list[str] | None = None
    method: bool | None = None
    parameters: list[str] | None = None


class SyntaxIssue(BaseModel):
    line: int | None
    column: int | None


class Structure(BaseModel):
    masked: list[str] | None = Field(default=None, exclude=True)
    signatures: dict[str, str] = Field(default_factory=dict, exclude=True)
    nodes: list[Node]
    syntax_error: SyntaxIssue | None


class FunctionMetric(BaseModel):
    name: str
    line: int
    complexity: int


class Metrics(BaseModel):
    loc: int
    sloc: int
    lloc: int
    comments: int
    blank: int
    maintainability_index: float
    cyclomatic_complexity: int
    functions: list[FunctionMetric]


class Finding(BaseModel):
    id: str
    rule_id: str
    title: str
    category: str
    severity: str | None = None
    confidence: str | None = None
    source: str
    description: str
    start_line: int
    end_line: int | None = None
    column: int | None = None
    suggested_fix: str | None = None
    verification_status: Literal["tool_reported"] = "tool_reported"


class Report(BaseModel):
    language: str = "python"
    language_metrics: dict[str, int | float | str] | None = None
    structure: Structure | None = None
    statuses: dict[str, Literal["passed", "failed", "timeout", "skipped", "invalid"]]
    findings: list[Finding] = []
    metrics: Metrics | None = None


class Response(BaseModel):
    success: bool
    data: Report | None
    error: str | None = None


def run_tool(tool, code):
    commands = {
        "ast": [*PYTHON, WORKER, "ast"],
        "radon": [*PYTHON, WORKER, "radon"],
        "ruff": [
            *PYTHON,
            "-m",
            "ruff",
            "check",
            "--isolated",
            "--no-cache",
            "--output-format=json",
            "--select=F,B,SIM,PERF,C4,PIE",
            "-",
        ],
        "bandit": [*PYTHON, "-m", "bandit", "-q", "-f", "json", "-"],
    }
    with TemporaryDirectory() as folder:
        result = subprocess.run(
            commands[tool],
            input=code.encode(),
            cwd=folder,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=8,
            check=False,
        )
    if result.returncode not in ((0, 1) if tool in ("ruff", "bandit") else (0,)):
        raise ValueError("Analyzer failed")
    return json.loads(result.stdout)


def normalize(tool, output, code):
    if tool == "bandit" and output["errors"]:
        raise ValueError("Incomplete scan")
    rows = output if tool == "ruff" else output["results"]
    lines_by_number = code.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if not isinstance(rows, list):
        raise TypeError("Invalid output")
    for index, row in enumerate(rows):
        identifier = f"{tool}-{index}"
        if tool == "ruff":
            # Avoid echoing literals from diagnostics and replacement edits.
            title = row.get("name") or row["code"]
            yield Finding(
                id=identifier,
                source=tool,
                category="quality",
                rule_id=row["code"],
                title=title,
                severity=row.get("severity"),
                description=row["message"]
                if row["code"] in {"F401", "F821", "F841"}
                else title.replace("-", " ").capitalize(),
                start_line=row["location"]["row"],
                column=row["location"]["column"],
                end_line=row["end_location"]["row"],
                suggested_fix=row["fix"]["message"]
                if row["code"] == "F401" and row.get("fix")
                else None,
            )
        else:
            lines = row.get("line_range") or []
            column = row.get("col_offset")
            title = row["test_name"].replace("_", " ")
            yield Finding(
                id=identifier,
                source=tool,
                category="security",
                rule_id=row["test_id"],
                title=title,
                description=title.capitalize(),
                severity=row["issue_severity"],
                confidence=row["issue_confidence"],
                start_line=row["line_number"],
                end_line=lines[-1] if lines else None,
                column=byte_column(lines_by_number, row["line_number"], column),
            )


def byte_column(lines, line, offset):
    # Bandit uses AST UTF-8 byte offsets; Ruff uses one-based character positions.
    if offset is None or offset < 0 or not 1 <= line <= len(lines):
        return None
    raw = lines[line - 1].encode("utf-8")
    if offset > len(raw):
        return None
    return len(raw[:offset].decode("utf-8")) + 1


def analyze(payload: Source) -> Report:
    if payload.language != "python":
        raise ValueError("Expected Python source")
    selected = payload.analysis_types if isinstance(payload, Request) else []
    report = Report(
        statuses={"ast": "skipped", **{TOOLS[k]: "skipped" for k in selected}}
    )
    with LIMIT:
        for tool in report.statuses:
            try:
                output = run_tool(tool, payload.code)
                if tool == "ast":
                    report.structure = Structure.model_validate(output)
                    if report.structure.syntax_error:
                        report.statuses[tool] = "invalid"
                        break
                elif tool == "radon":
                    report.metrics = Metrics.model_validate(output)
                else:
                    report.findings.extend(list(normalize(tool, output, payload.code)))
                report.statuses[tool] = "passed"
            except subprocess.TimeoutExpired:
                report.statuses[tool] = "timeout"
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                report.statuses[tool] = "failed"
            if not report.structure:
                break
    return report
