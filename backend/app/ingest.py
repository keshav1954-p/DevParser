"""Read bounded text into memory. No filesystem extraction or submitted configuration."""

import base64
import io
import os
import re
import stat
import time
import unicodedata
import zipfile
import zlib
from hashlib import sha256
from urllib.parse import quote

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

EXT = {
    "py": "python",
    "java": "java",
    "js": "javascript",
    "ts": "typescript",
    "mjs": "javascript",
    "cjs": "javascript",
}
BLOCK = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "env",
    "build",
    "target",
    "dist",
    "out",
    "coverage",
    "__pycache__",
    "vendor",
    "site-packages",
}
COUNT = int(os.getenv("PROJECT_FILES", "16"))
TOTAL = int(os.getenv("PROJECT_BYTES", "192000"))
if not (1 <= COUNT <= 64 and 1 <= TOTAL <= 512000):
    raise RuntimeError("Invalid project limits")
SECRET = re.compile(
    r"""(?ix)-----BEGIN[^-]*PRIVATE\ KEY-----|(?:AIza|AKIA|gh[pousr]_|github_pat_|sk-|sb_secret_)[\w-]{10,}|(?:password|passwd|secret|token|api[_-]?key|authorization)["']?\s*[:=]\s*["']?[^\s"']{3,}|bearer\s+[\w.-]{8,}|://[^/\s]+:[^/\s]+@"""
)


class File(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(max_length=240)
    code: str = Field(max_length=32000)


def reject(message="Unsafe or unsupported project input.", status=422):
    raise HTTPException(status, message)


def path_language(path):
    if (
        not path
        or len(path) > 240
        or unicodedata.normalize("NFC", path) != path
        or re.search(r'[\\:\x00-\x1f<>?"*|]', path)
    ):
        reject()
    parts = path.split("/")
    if any(p in ("", ".", "..") or p.endswith((" ", ".")) for p in parts):
        reject()
    if any(
        p.startswith(".") or p.casefold() in BLOCK for p in parts
    ) or path.lower().endswith((".min.js", ".d.ts")):
        return None
    return EXT.get(parts[-1].rpartition(".")[2]) if "." in parts[-1] else None


def collect(files):
    seen = set()
    rows = []
    skipped = total = 0
    hashes = {}
    for i, file in enumerate(files):
        if i >= COUNT:
            reject("File count limit exceeded.", 413)
        lang = path_language(file.path)
        key = file.path.casefold()
        if key in seen:
            reject("Ambiguous file paths.")
        seen.add(key)
        try:
            raw = file.code.encode()
        except UnicodeError:
            reject()
        total += len(raw)
        if total > TOTAL:
            reject("Project byte limit exceeded.", 413)
        if (
            not lang
            or not file.code.strip()
            or SECRET.search(file.path)
            or SECRET.search(file.code)
            or any(ord(c) < 32 and c not in "\r\n\t\f" for c in file.code)
        ):
            skipped += 1
            continue
        digest = sha256(raw).hexdigest()
        rows.append(
            {
                "path": file.path,
                "language": lang,
                "code": file.code,
                "hash": digest,
                "bytes": len(raw),
                "duplicate_of": hashes.get(digest),
            }
        )
        hashes.setdefault(digest, file.path)
    if not rows:
        reject("No eligible source files.")
    return {"files": rows, "excluded": skipped}


def decode(path, raw):
    try:
        return File(path=path, code=raw.decode("utf-8-sig"))
    except ValueError:
        reject("Expected UTF-8 source up to 32,000 characters.")


def archive(raw):
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            entries = z.infolist()
            if len(entries) > COUNT * 4 or sum(e.file_size for e in entries) > TOTAL:
                reject("Archive limits exceeded.", 413)
            files = []
            skipped = 0
            for e in entries:
                if (
                    e.orig_filename != e.filename
                    or e.flag_bits & 1
                    or stat.S_IFMT(e.external_attr >> 16)
                    not in (0, stat.S_IFREG, stat.S_IFDIR)
                ):
                    reject()
                lang = path_language(e.filename.removesuffix("/"))
                if e.is_dir():
                    continue
                if (
                    e.filename.lower().endswith((".zip", ".tar", ".gz", ".7z"))
                    or e.file_size > 100 * max(e.compress_size, 1)
                    or e.compress_type not in (0, 8)
                ):
                    reject()
                if not lang:
                    skipped += 1
                    continue
                if len(files) >= COUNT:
                    reject("Too many files.", 413)
                with z.open(e) as stream:
                    data = stream.read(min(TOTAL, 128000) + 1)
                if len(data) != e.file_size or data.startswith(b"PK\x03\x04"):
                    reject()
                files.append(decode(e.filename, data))
            result = collect(files)
            result["excluded"] += skipped
            return result
    except (
        zlib.error,
        zipfile.BadZipFile,
        RuntimeError,
        EOFError,
        ValueError,
        NotImplementedError,
    ):
        reject()


class GitHub(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repository: str = Field(
        pattern=r"^[A-Za-z0-9_-]{1,80}/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$"
    )
    branch: str = Field(
        default="main", pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,119}$"
    )


def github(spec, credential=None):
    headers = {"Accept-Encoding": "identity"}
    if credential is not None:
        if not re.fullmatch(r"github_pat_[A-Za-z0-9_]{30,200}", credential):
            reject("Expected a repository-scoped fine-grained token.", 403)
        headers["Authorization"] = "Bearer " + credential
    if SECRET.search(spec.repository) or SECRET.search(spec.branch):
        reject()
    if ".." in spec.branch or "//" in spec.branch:
        reject()
    deadline = time.monotonic() + 30
    budget = 3000000
    with httpx.Client(timeout=6, follow_redirects=False, trust_env=False) as client:

        def get(route):
            nonlocal budget
            if time.monotonic() > deadline:
                reject("GitHub deadline reached.", 504)
            with client.stream(
                "GET",
                f"https://api.github.com/repos/{spec.repository}/{route}",
                headers=headers,
            ) as r:
                if r.status_code == 401:
                    reject("GitHub authorization rejected.", 403)
                if r.status_code in (403, 429):
                    reject("GitHub denied access or rate limited.", 429)
                if (
                    r.status_code != 200
                    or r.headers.get("content-encoding", "identity") != "identity"
                ):
                    reject("GitHub resource unavailable.", 502)
                raw = bytearray()
                for chunk in r.iter_raw():
                    budget -= len(chunk)
                    if budget < 0 or time.monotonic() > deadline:
                        reject("GitHub retrieval limit.", 413)
                    raw.extend(chunk)
                import json

                return json.loads(raw)

        def sha(value):
            if not re.fullmatch("[0-9a-f]{40}", value):
                reject()
            return value

        try:
            commit = get("commits/" + quote(spec.branch, safe=""))
            tree = get(
                "git/trees/" + sha(commit["commit"]["tree"]["sha"]) + "?recursive=1"
            )
            if tree["truncated"]:
                reject("Tree too large.", 413)
            files = []
            skipped = 0
            for item in tree["tree"]:
                if item["type"] == "tree":
                    continue
                path = item["path"]
                if item["mode"] not in ("100644", "100755") or not path_language(path):
                    skipped += 1
                    continue
                if len(files) >= COUNT or item["size"] > TOTAL:
                    reject("Repository exceeds limits.", 413)
                blob = get("git/blobs/" + sha(item["sha"]))
                if blob["encoding"] != "base64":
                    reject()
                files.append(decode(path, base64.b64decode(blob["content"])))
            result = collect(files)
            result["excluded"] += skipped
            return {**result, **spec.model_dump(), "commit": sha(commit["sha"])}
        except (httpx.HTTPError, ValueError, TypeError, KeyError, RecursionError):
            reject("GitHub response unavailable.", 502)
