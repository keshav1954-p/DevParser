# Evaluation v1

The [dataset](../backend/evaluation/v1.json) contains 14 synthetic inputs, each with a language, primary source, expected issue, expected line and optional helper. Eleven have a labeled issue and three are negative controls. Examples span four languages, syntax errors, unused names, types, an unsafe literal, edge conditions, readability, nesting and a cross-file call. No submission is executed.

From backend:

~~~powershell
..\.venv\Scripts\python.exe -m evaluation.run
# Optional, synthetic fixtures only. Requires a configured local Ollama model:
..\.venv\Scripts\python.exe -m evaluation.run --local
~~~

The [runner](../backend/evaluation/run.py) uses one primary label per example, not every warning. A wrong non-clean label counts as a false positive and also misses the expected issue when positive. False-positive rate uses only the three clean cases. Line accuracy uses only correctly classified positive cases. Incomplete model batches are not scored as clean. The static baseline maps selected rules to labels and does not reason across files.

## Local checkpoint measurements

Paired Ollama qwen3:4b run with the same examples, batches of up to four, structured output, temperature zero and thinking disabled. The hybrid arm additionally received statuses, rule IDs, lines and symbol records. These are classification fixtures, not full production repository conversations.

| Arm | TP / FP / FN | Precision | Recall | Clean cases flagged | Correct line on hits | Seconds | Input / output tokens |
|---|---|---:|---:|---:|---:|---:|---:|
| Static only | 7 / 0 / 4 | 100% | 63.6% | 0/3 | 7/7 | 36.58 | n/a |
| Model only | 3 / 7 / 8 | 30.0% | 27.3% | 1/3 | 0/3 | 28.91 | 775 / 590 |
| Hybrid | 5 / 6 / 6 | 45.5% | 45.5% | 1/3 | 4/5 | 22.96 | 1,830 / 565 |

Times are single-run wall times. Model arms exclude building static reports. An earlier single-batch hybrid attempt returned incomplete output and was not included in the paired comparison. Do not infer a speedup, calibrated confidence or general superiority from this sample.

Evidence improved this model's label and line performance relative to the model alone, but static rules recovered more labeled issues. The model missed empty-list division in both arms; it identified the cross-file index failure but returned line zero. A correct label is not necessarily a correct explanation. Qualitative review found the model-only answer incorrectly described a Java method parameter as untyped, and the hybrid answer incorrectly flagged a valid function as unused. No independently graded explanation-accuracy percentage is available. Before release, expand the corpus, repeat runs and grade explanations against a reviewed rubric.

The deterministic refactoring fixture removed one unused import (one deleted line), retained the expected statement and passed syntax validation (1/1). A stale request was rejected. Separate tests cover malformed model responses, invalid edits and overlapping patches. The local integration script verifies atomic two-file application and rejection of a stale second save. These are targeted checks, not a statistical patch-relevance score. Regression-test success on submitted code is **not measured**: [runtime validation is disabled](RUNTIME.md).
