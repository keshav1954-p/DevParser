"""Isolated structural parser. Never load submitted classes."""

import hashlib
import json
import sys

import tree_sitter_java
from tree_sitter import Language, Parser

TYPES = {
    "class_declaration",
    "interface_declaration",
    "enum_declaration",
    "record_declaration",
    "annotation_type_declaration",
}
METHODS = {
    "method_declaration",
    "constructor_declaration",
    "compact_constructor_declaration",
}
OTHER = {
    "method_invocation",
    "package_declaration",
    "import_declaration",
    "variable_declarator",
    "catch_clause",
    "finally_clause",
    "switch_expression",
    "lambda_expression",
    "resource",
    "ternary_expression",
}


def parse(code):
    raw = code.encode()
    lines = code.split("\n")
    root = Parser(Language(tree_sitter_java.language())).parse(raw).root_node
    nodes, signatures, bodies = [], [], {}
    duplicates = []
    stack = [(root, 0, None)]
    masked = bytearray(raw)

    def field(node, key):
        child = node.child_by_field_name(key)
        return child.text.decode() if child else None

    def column(point):
        return len(lines[point.row].encode()[: point.column].decode()) + 1

    while stack:
        n, depth, parent = stack.pop()
        if depth > 96 or len(nodes) > 5000:
            raise ValueError("Structure limit")
        kind = n.type
        if n.is_missing or n.is_error:
            return {
                "nodes": [],
                "syntax_error": {
                    "line": n.start_point.row + 1,
                    "column": column(n.start_point),
                },
            }
        if kind.endswith(("_literal", "_comment")):
            masked[n.start_byte : n.end_byte] = bytes(
                10 if b == 10 else 42 for b in n.text
            )
            continue
        if kind in TYPES | METHODS | OTHER or kind.endswith("_statement"):
            name = field(n, "name")
            item = {
                "kind": kind,
                "name": name,
                "line": n.start_point.row + 1,
                "end_line": n.end_point.row + 1,
                "column": column(n.start_point),
                "end_column": column(n.end_point),
                "depth": depth,
                "parent": parent,
            }
            if kind in TYPES | METHODS:
                body = n.child_by_field_name("body")
                signatures.append(
                    raw[n.start_byte : body.start_byte if body else n.end_byte]
                )
                mods = next((c for c in n.children if c.type == "modifiers"), None)
                item["modifiers"] = (
                    [c.type for c in mods.children if not c.is_named] if mods else []
                )
                for key in ("type_parameters", "superclass", "interfaces", "type"):
                    item[key] = field(n, key)
                if kind == "interface_declaration":
                    item["interfaces"] = next(
                        (
                            c.text.decode()
                            for c in n.children
                            if c.type == "extends_interfaces"
                        ),
                        None,
                    )
                parent = f"{parent}.{name}" if parent else name
                depth += 1
                if kind in METHODS:
                    args = n.child_by_field_name("parameters")
                    item.update(
                        method=True,
                        parameters=[
                            a.text.decode()
                            for a in args.named_children
                            if a.type.endswith("parameter")
                        ]
                        if args
                        else [],
                    )
                    if body and body.named_child_count >= 2:
                        digest = hashlib.sha256(body.text).digest()
                        if digest in bodies:
                            duplicates.append((item["line"], bodies[digest]))
                        bodies[digest] = item["line"]
            elif kind in {"package_declaration", "import_declaration"}:
                item["name"] = n.text.decode().split(None, 1)[1].rstrip(";")
            elif kind == "variable_declarator":
                item["type"] = field(n.parent, "type")
            nodes.append(item)
        stack.extend((child, depth, parent) for child in reversed(n.named_children))
        if root.has_error:
            stack.extend(
                (child, depth, parent)
                for child in n.children
                if not child.is_named and child.is_missing
            )
    if root.has_error:
        return {"nodes": [], "syntax_error": {"line": None, "column": None}}
    return {
        "nodes": nodes,
        "syntax_error": None,
        "masked": masked.decode().split("\n"),
        "duplicates": duplicates,
        "signatures": {
            "interfaces": hashlib.sha256(b"\0".join(signatures)).hexdigest(),
            "source changed (behavior unverified)": hashlib.sha256(raw).hexdigest(),
        },
    }


if __name__ == "__main__":
    print(json.dumps(parse(sys.stdin.read())))
