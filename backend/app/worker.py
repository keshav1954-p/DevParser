"""Trusted worker entry point. Input is data, never a module."""

import ast
import hashlib
import json
import sys

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
KINDS = (
    ast.ClassDef,
    ast.Import,
    ast.ImportFrom,
    ast.Assign,
    ast.AnnAssign,
    ast.AugAssign,
    ast.NamedExpr,
    ast.For,
    ast.AsyncFor,
    ast.While,
    ast.If,
    ast.IfExp,
    ast.Match,
    ast.Return,
    ast.Call,
)


def structure(code):
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return {"syntax_error": {"line": exc.lineno, "column": exc.offset}, "nodes": []}
    nodes = []

    def visit(node, depth, scope):
        item = {"kind": type(node).__name__, "depth": depth}
        if isinstance(node, FUNCTIONS):
            args = node.args
            params = [
                *args.posonlyargs,
                *args.args,
                args.vararg,
                *args.kwonlyargs,
                args.kwarg,
            ]
            item.update(
                name=node.name,
                method=isinstance(scope, ast.ClassDef),
                parameters=[p.arg for p in params if p],
            )
        elif isinstance(node, ast.ClassDef):
            item["name"] = node.name
            item["superclass"] = (
                ", ".join(b.id for b in node.bases if isinstance(b, ast.Name)) or None
            )
        elif isinstance(node, ast.Call):
            item["name"] = getattr(node.func, "id", getattr(node.func, "attr", None))
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            item["names"] = [alias.name for alias in node.names]
            if isinstance(node, ast.ImportFrom):
                item["name"] = "." * node.level + (node.module or "")
        elif isinstance(
            node, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.NamedExpr)
        ):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            item["names"] = [
                n.id
                for target in targets
                for n in ast.walk(target)
                if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)
            ]
        if isinstance(node, FUNCTIONS + KINDS):
            item["parent"] = getattr(scope, "name", None)
            item.update(line=node.lineno, end_line=node.end_lineno)
            nodes.append(item)
        if isinstance(node, FUNCTIONS + (ast.ClassDef,)):
            scope = node
        nested = any(
            isinstance(child, ast.stmt) for child in ast.iter_child_nodes(node)
        )
        for child in ast.iter_child_nodes(node):
            visit(child, depth + int(nested and isinstance(node, ast.stmt)), scope)

    visit(tree, 0, tree)
    groups = {
        name: []
        for name in (
            "interfaces",
            "imports",
            "returns",
            "exceptions",
            "calls and resources",
            "conditions and arithmetic",
            "execution order",
            "assignments and values",
        )
    }
    for node in ast.walk(tree):
        if isinstance(node, FUNCTIONS + (ast.ClassDef,)):
            groups["interfaces"].append(
                (
                    type(node).__name__,
                    node.name,
                    [
                        ast.dump(child)
                        for field, value in ast.iter_fields(node)
                        if field != "body"
                        for child in (value if isinstance(value, list) else [value])
                        if isinstance(child, ast.AST)
                    ],
                )
            )
        for name, kinds in (
            ("imports", (ast.Import, ast.ImportFrom)),
            ("returns", (ast.Return, ast.Yield)),
            ("assignments and values", (ast.Assign, ast.AnnAssign, ast.AugAssign)),
            ("exceptions", (ast.Raise, ast.Try, ast.Assert)),
            ("calls and resources", (ast.Call, ast.With, ast.AsyncWith)),
            ("conditions and arithmetic", (ast.Compare, ast.BinOp, ast.BoolOp)),
        ):
            if isinstance(node, kinds):
                groups[name].append(ast.dump(node))
        if isinstance(node, ast.stmt):
            groups["execution order"].append(type(node).__name__)
    signatures = {
        name: hashlib.sha256(repr(items).encode()).hexdigest()
        for name, items in groups.items()
    }
    return {"nodes": nodes, "syntax_error": None, "signatures": signatures}


def metrics(code):
    from radon.complexity import add_inner_blocks, cc_visit
    from radon.metrics import mi_visit
    from radon.raw import analyze
    from radon.visitors import ComplexityVisitor, Function

    raw = analyze(code)
    blocks = add_inner_blocks(cc_visit(code))
    return {
        "loc": raw.loc,
        "sloc": raw.sloc,
        "lloc": raw.lloc,
        "comments": raw.comments,
        "blank": raw.blank,
        "maintainability_index": round(mi_visit(code, multi=True), 2),
        "cyclomatic_complexity": ComplexityVisitor.from_code(code).total_complexity,
        "functions": [
            {"name": b.fullname, "line": b.lineno, "complexity": b.complexity}
            for b in blocks
            if isinstance(b, Function)
        ],
    }


if __name__ == "__main__":
    source = sys.stdin.buffer.read().decode("utf-8")
    print(json.dumps(structure(source) if sys.argv[1] == "ast" else metrics(source)))
