"""Single-snapshot structural evidence. Edges are not runtime call traces."""

import posixpath
import re
from collections import defaultdict

from . import analysis, languages

SYMBOLS = {
    "FunctionDef",
    "AsyncFunctionDef",
    "ClassDef",
    "class_declaration",
    "interface_declaration",
    "constructor_declaration",
    "method_declaration",
    "enum_declaration",
    "record_declaration",
    "ClassDeclaration",
    "MethodDeclaration",
    "InterfaceDeclaration",
    "FunctionDeclaration",
    "ArrowFunction",
    "FunctionExpression",
    "TypeAliasDeclaration",
}
IMPORTS = {
    "Import",
    "ImportFrom",
    "import_declaration",
    "ImportDeclaration",
    "ExportDeclaration",
}
CALLS = {"Call", "method_invocation", "CallExpression", "NewExpression"}


def inspect_file(file, full=False):
    lang = file["language"]
    adapter = languages.resolve(lang)
    payload = (
        analysis.Request(
            language=lang, code=file["code"], analysis_types=list(adapter.tools)
        )
        if full
        else analysis.Source(language=lang, code=file["code"])
    )
    report = adapter.parse(payload)
    symbols = []
    refs = []
    if report.structure and not report.structure.syntax_error:
        for n in report.structure.nodes:
            if n.kind in SYMBOLS:
                symbols.append(
                    {
                        "kind": n.kind,
                        "name": n.name,
                        "line": n.line,
                        "end": n.end_line,
                        "parent": n.parent,
                        "parameters": n.parameters,
                        "type": n.type,
                    }
                )
            if n.kind in IMPORTS:
                for name in [n.name] if n.name else n.names or []:
                    refs.append(
                        ("import", name.strip("'\"").removeprefix("static "), n.line)
                    )
            if n.kind in CALLS and n.name:
                refs.append(("possible call", n.name.split(".")[-1], n.line))
            for kind, target in (
                ("inherits", n.superclass),
                ("implements", n.interfaces),
            ):
                if target:
                    for name in re.findall(
                        r"\b[A-Za-z_]\w*", re.sub("<[^>]*>", "", target)
                    ):
                        if name not in {"extends", "implements"}:
                            refs.append((kind, name, n.line))
    return {
        "path": file["path"],
        "language": lang,
        "statuses": report.statuses,
        "symbols": symbols[:300],
        "references": refs[:500],
        "truncated": len(refs) > 500
        or len(symbols) > 300
        or len(report.findings) > 200,
        "findings": [f.model_dump(exclude_none=True) for f in report.findings[:200]],
    }


def target_paths(path, lang, name):
    folder = posixpath.dirname(path)
    if lang == "python":
        level = len(name) - len(name.lstrip("."))
        module = name[level:].replace(".", "/")
        if level:
            module = posixpath.normpath(
                posixpath.join(folder, "../" * (level - 1), module)
            )
        return [module + ".py", module + "/__init__.py"]
    if lang == "java":
        return [name.replace(".", "/") + ".java"]
    if not name.startswith("."):
        return []
    base = posixpath.normpath(posixpath.join(folder, name))
    return [base] + [
        base + ext for ext in (".ts", ".js", ".mjs", ".cjs", "/index.js", "/index.ts")
    ]


def graph(records):
    paths = {r["path"] for r in records}
    adjacency = {p: set() for p in sorted(paths)}
    symbols = defaultdict(set)
    for record in records:
        for symbol in record["symbols"]:
            if symbol["name"]:
                symbols[record["language"], symbol["name"]].add(record["path"])
    edges = []
    for record in records:
        path, lang = record["path"], record["language"]
        for kind, name, line in record["references"]:
            if kind == "import":
                candidates = target_paths(path, lang, name)
                options = {
                    p
                    for p in paths
                    if p in candidates
                    or (lang == "java" and any(p.endswith("/" + c) for c in candidates))
                }
            else:
                options = symbols[lang, name]
            target = next(iter(options)) if len(options) == 1 else None
            if target and kind == "import":
                adjacency[path].add(target)
            edges.append(
                {
                    "path": path,
                    "line": line,
                    "kind": kind,
                    "name": name,
                    "target": target,
                    "status": "inferred" if target else "unresolved",
                }
            )

    def reachable(start):
        visited = set()
        pending = list(adjacency[start])
        while pending:
            node = pending.pop()
            if node not in visited:
                visited.add(node)
                pending.extend(adjacency[node] - visited)
        return visited

    incoming = set().union(*adjacency.values())
    return {
        "edges": edges,
        "cycles": [p for p in adjacency if p in reachable(p)],
        "no_incoming": sorted(paths - incoming),
        "coupled": [p for p, v in adjacency.items() if len(v) >= 4],
        "large": [
            (r["path"], s["line"])
            for r in records
            for s in r["symbols"]
            if s["end"] - s["line"] >= 49
        ],
    }


def retrieve(files, records, question, focus=None):
    terms = set(re.findall(r"[\w$]+", question.casefold())) - {
        "the",
        "a",
        "is",
        "of",
        "in",
        "and",
        "what",
        "how",
        "does",
    }
    ranked = []
    edges = graph(records)["edges"]
    paths = {r["path"] for r in records}
    roots = {p for p in paths if p == focus or p.casefold() in question.casefold()}
    roots.update(
        r["path"]
        for r in records
        if any((s["name"] or "").casefold() in terms for s in r["symbols"])
    )
    neighbors = {
        p
        for e in edges
        if e["target"] and ({e["target"], e["path"]} & roots)
        for p in (e["path"], e["target"])
    }
    for row in records:
        path = row["path"]
        lines = files[path].split("\n")
        names = {
            s["line"] for s in row["symbols"] if (s["name"] or "").casefold() in terms
        }
        matches = [
            (len(terms.intersection(re.findall(r"[\w$]+", line.casefold()))), -i)
            for i, line in enumerate(lines, 1)
        ]
        hits, index = max(matches)
        if roots and path not in roots and path not in neighbors and not hits:
            continue
        center = min(names) if names else -index
        start = max(1, center - 4)
        end = min(len(lines), center + 10)
        ranked.append(
            (
                -(100 * (path in roots) + 40 * (path in neighbors) + min(hits, 20)),
                path,
                start,
                end,
            )
        )
    return [{"path": p, "start": a, "end": b} for _, p, a, b in sorted(ranked)[:5]]
