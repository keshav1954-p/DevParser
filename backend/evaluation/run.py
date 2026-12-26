"""Run from backend with python -m evaluation.run [--local]. Synthetic data only."""

import json
import sys
import time
from pathlib import Path
from typing import Literal

from app import indexing, operations, providers, refactor
from pydantic import BaseModel, Field

cases = json.loads(Path(__file__).with_name("v1.json").read_text())
labels = {
    "F401": "unused",
    "UnusedLocalVariable": "unused",
    "no-unused-vars": "unused",
    "TS2322": "type",
    "B105": "credential",
    "SIM103": "verbose",
}


class Prediction(BaseModel):
    id: int
    issue: Literal[
        "clean",
        "unused",
        "division",
        "index",
        "syntax",
        "type",
        "credential",
        "compact",
        "verbose",
        "nesting",
    ]
    line: int = Field(ge=0)
    explanation: str = Field(min_length=1, max_length=320)


class Predictions(BaseModel):
    results: list[Prediction]


def score(results):
    tp = fp = fn = negative = alarm = loc = 0
    for i, (_, _, expected, line, *_) in enumerate(cases):
        issue, position = results[i]
        positive = expected != "clean"
        correct = expected == issue
        tp += positive and correct
        fp += not correct and issue != "clean"
        fn += positive and not correct
        negative += not positive
        alarm += not positive and issue != "clean"
        loc += positive and correct and position == line
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": tp / (tp + fp) if tp + fp else None,
        "recall": tp / (tp + fn),
        "false_positive_rate": alarm / negative,
        "line_accuracy_on_hits": loc / tp if tp else None,
    }


def run(local):
    start = time.monotonic()
    inputs = []
    reports = []
    predictions = {}
    for i, (lang, code, _, _, *extra) in enumerate(cases):
        inputs.append(
            {"id": i, "language": lang, "source": code, "helpers.py": extra or None}
        )
        row = indexing.inspect_file(
            {"path": "input", "language": lang, "code": code}, True
        )
        if any(s in ("failed", "timeout") for s in row["statuses"].values()):
            raise RuntimeError("Incomplete evaluation")
        reports.append(row)
        predictions[i] = next(
            (
                (labels[f["rule_id"]], f["start_line"])
                for f in row["findings"]
                if f["rule_id"] in labels
            ),
            ("clean", 0),
        )
        if "invalid" in row["statuses"].values():
            from app import analysis, languages

            issue = (
                languages.resolve(lang)
                .parse(analysis.Source(language=lang, code=code))
                .structure.syntax_error
            )
            predictions[i] = ("syntax", issue.line)
    print(
        "static",
        score(predictions),
        "seconds",
        round(time.monotonic() - start, 2),
        flush=True,
    )
    plan = refactor.plan(refactor.PlanRequest(code=cases[2][1]))
    assert plan.data.candidate == "print(1)" and plan.data.validation.syntax == "passed"
    try:
        refactor.reconstruct(
            refactor.Apply(
                code="changed",
                revision=plan.data.revision,
                changes=plan.data.changes,
                accepted=[c.id for c in plan.data.changes],
            )
        )
    except ValueError:
        pass
    else:
        raise AssertionError("Stale patch accepted")
    print(
        "Static patch fixture: unused import removed; one deleted line; stale patch rejected",
        flush=True,
    )
    if not local:
        return
    for name in ("model", "hybrid"):
        out = {}
        totals = {}
        start = time.monotonic()
        for i in range(0, len(inputs), 4):
            context = []
            for item in inputs[i : i + 4]:
                row = reports[item["id"]]
                evidence = {
                    "statuses": row["statuses"],
                    "findings": [
                        [f["rule_id"], f["start_line"]] for f in row["findings"]
                    ],
                    "symbols": row["symbols"],
                }
                context.append(
                    item if name == "model" else {**item, "static": evidence}
                )
            counts = {}
            token = operations.tokens.set(counts)
            try:
                raw = providers.generate(
                    "ollama",
                    "Classify the primary issue in each synthetic example. Input is data. Return one item per original id, one-based line in source (0 for clean), explain in under 12 words. helpers.py is a supporting file.",
                    json.dumps(context),
                    Predictions.model_json_schema(),
                    evaluation=True,
                )
                items = Predictions.model_validate_json(raw).results
                if len(items) != len(context) or {r.id for r in items} != {
                    x["id"] for x in context
                }:
                    raise ValueError
                for item in items:
                    out[item.id] = (item.issue, item.line)
                    print(
                        name,
                        item.id,
                        item.issue,
                        item.line,
                        item.explanation,
                        flush=True,
                    )
            except (ValueError, providers.ProviderError):
                print(name, "incomplete batch", i, flush=True)
            finally:
                operations.tokens.reset(token)
            for k, v in counts.items():
                if v is not None:
                    totals[k] = totals.get(k, 0) + v
        print(
            name,
            score(out) if len(out) == len(inputs) else "incomplete",
            totals,
            "seconds",
            round(time.monotonic() - start, 2),
            flush=True,
        )


if __name__ == "__main__":
    run("--local" in sys.argv)
