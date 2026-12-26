import gzip
import os
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path

import radon
from jdk4py import JAVA_HOME

base = Path(__file__).resolve().parents[1] / "backend"
runtime = Path(tempfile.mkdtemp(prefix="devparser-tools-"))
# Only build-time dependencies, never submitted files.
with gzip.open(base / "node.gz", "rb") as source, (runtime / "node").open("wb") as output:
    shutil.copyfileobj(source, output)
(runtime / "node").chmod(0o700)
with tarfile.open(base / "modules.tgz") as archive:
    archive.extractall(runtime, filter="data")
(runtime / "app").mkdir()
shutil.copyfile(base / "app/scripts.cjs", runtime / "app/scripts.cjs")
os.environ["PMD_HOME"] = str(base / "pmd-bin-7.17.0")
os.environ["PATH"] = os.pathsep.join([str(Path(JAVA_HOME) / "bin"), str(runtime), os.environ["PATH"]])

from backend.app.main import app
from backend.app import analysis, scripts

scripts.ANALYZER_ROOT = runtime

# The serverless site-packages folder is not in isolated Python's default path.
bootstrap = """
import sys, runpy
sys.path.insert(0, sys.argv.pop(1))
sys.argv.pop(0)
if sys.argv[0] == "-m":
    sys.argv.pop(0)
    runpy.run_module(sys.argv[0],run_name="__main__",alter_sys=True)
else:
    runpy.run_path(sys.argv[0],run_name="__main__")
"""
analysis.PYTHON.extend(["-c", bootstrap, str(Path(radon.__file__).resolve().parents[1])])
