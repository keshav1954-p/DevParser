import json
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from . import analysis

ANALYZER_ROOT = Path(__file__).resolve().parents[1]


def analyze(payload: analysis.Source) -> analysis.Report:
    checks = payload.analysis_types if isinstance(payload, analysis.Request) else []
    worker = ANALYZER_ROOT / "app" / "scripts.cjs"
    try:
        with TemporaryDirectory() as directory:
            result = subprocess.run(
                [
                    shutil.which("node") or "node",
                    "--max-old-space-size=224",
                    str(worker),
                ],
                input=json.dumps(
                    {
                        "code": payload.code,
                        "language": payload.language,
                        "checks": checks,
                    }
                ).encode(),
                capture_output=True,
                cwd=directory,
                env={
                    k: os.environ[k]
                    for k in ("SYSTEMROOT", "TEMP", "TMP")
                    if k in os.environ
                },
                timeout=15,
                check=True,
            )
        return analysis.Report.model_validate_json(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        return analysis.Report(
            language=payload.language,
            statuses={
                "typescript": "timeout"
                if isinstance(exc, subprocess.TimeoutExpired)
                else "failed"
            },
        )
