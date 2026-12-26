"""Static Java analysis. PMD runs with trusted rules and no project classpath."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from . import analysis

PARSER = "tree-sitter-java"
TOOLS = {"bugs": "pmd", "complexity": "pmd"}
RULES = {
    "bugs": [
        "bestpractices/UnusedLocalVariable",
        "codestyle/UnnecessaryImport",
        "codestyle/UnnecessaryReturn",
        "errorprone/EmptyCatchBlock",
        "errorprone/AssignmentInOperand",
        "errorprone/UnconditionalIfStatement",
        "bestpractices/UnusedPrivateField",
    ],
    "complexity": [
        "design/AvoidDeeplyNestedIfStmts",
        "design/CyclomaticComplexity",
        "design/CognitiveComplexity",
        "design/ExcessiveParameterList",
    ],
}


def pmd(code, checks):
    home = Path(
        os.getenv("PMD_HOME") or Path(sys.prefix) / "tools/pmd-bin-7.17.0"
    ).resolve()
    java = shutil.which("java")
    if not java or not (home / "lib").is_dir():
        raise FileNotFoundError
    rules = ",".join(
        "category/java/" + rule.replace("/", ".xml/")
        for check in sorted(set(checks))
        for rule in RULES[check]
    )
    with TemporaryDirectory() as folder:
        Path(folder, "Input.java").write_bytes(code.encode())
        args = [
            java,
            "-Xmx256m",
            "-Dfile.encoding=UTF-8",
            "-cp",
            str(home / "lib/*"),
            "net.sourceforge.pmd.cli.PmdCli",
            "check",
            "-d",
            "Input.java",
            "-R",
            rules,
            "-f",
            "json",
            "--no-cache",
            "-t",
            "1",
            "--no-fail-on-violation",
        ]
        result = subprocess.run(
            args,
            cwd=folder,
            env={
                k: os.environ[k]
                for k in ("SYSTEMROOT", "TEMP", "TMP")
                if k in os.environ
            },
            capture_output=True,
            timeout=15,
            check=True,
        )
        data = json.loads(result.stdout)
    if data["processingErrors"] or data["configurationErrors"]:
        raise ValueError("Incomplete PMD report")
    for file in data["files"]:
        for i, v in enumerate(file["violations"]):
            rule = v["rule"]
            yield analysis.Finding(
                id=f"pmd-{i}",
                source="pmd",
                rule_id=rule,
                title=rule,
                category="complexity" if v["ruleset"] == "Design" else "quality",
                severity=f"PMD priority {v['priority']}",
                description=rule,
                start_line=v["beginline"],
                end_line=v["endline"],
                column=v["begincolumn"],
            )


def analyze(payload: analysis.Source) -> analysis.Report:
    checks = payload.analysis_types if isinstance(payload, analysis.Request) else []
    status = {PARSER: "failed"}
    if checks:
        status["pmd"] = "skipped"
    report = analysis.Report(language="java", statuses=status)
    worker = str(Path(__file__).with_name("java_worker.py").resolve())
    with analysis.LIMIT:
        try:
            with TemporaryDirectory() as folder:
                result = subprocess.run(
                    [*analysis.PYTHON, worker],
                    cwd=folder,
                    input=payload.code.encode(),
                    capture_output=True,
                    timeout=8,
                    check=True,
                )
            data = json.loads(result.stdout)
            report.structure = analysis.Structure.model_validate(data)
            if report.structure.syntax_error:
                report.statuses[PARSER] = "invalid"
                return report
            report.statuses[PARSER] = "passed"
            if "bugs" in checks:
                for i, (line, previous) in enumerate(data["duplicates"]):
                    report.findings.append(
                        analysis.Finding(
                            id=f"duplicate-{i}",
                            source=PARSER,
                            rule_id="IdenticalBody",
                            category="quality",
                            title="Identical method body",
                            description=f"Exact body match with method at line {previous}.",
                            start_line=line,
                        )
                    )
            if "complexity" in checks:
                report.language_metrics = {
                    "methods": sum(bool(n.method) for n in report.structure.nodes),
                    "max_symbol_depth": max(
                        (n.depth for n in report.structure.nodes), default=0
                    ),
                }
            if checks:
                report.findings.extend(list(pmd(payload.code, checks)))
                report.statuses["pmd"] = "passed"
        except (
            OSError,
            subprocess.SubprocessError,
            ValueError,
            KeyError,
            TypeError,
        ) as exc:
            stage = "pmd" if report.statuses[PARSER] == "passed" and checks else PARSER
            report.statuses[stage] = (
                "timeout" if isinstance(exc, subprocess.TimeoutExpired) else "failed"
            )
    return report


def scan(code: str) -> analysis.Report:
    return analyze(
        analysis.Request.model_construct(
            language="java", code=code, analysis_types=list(TOOLS)
        )
    )
