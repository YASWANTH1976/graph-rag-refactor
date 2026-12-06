import ast
from dataclasses import dataclass, field
from pathlib import Path

NOISE_CALLS = {
    "str",
    "int",
    "float",
    "bool",
    "dict",
    "list",
    "set",
    "tuple",
    "len",
    "any",
    "all",
    "sum",
    "min",
    "max",
    "round",
    "print",
    "open",
    "isinstance",
    "strip",
    "lstrip",
    "rstrip",
    "lower",
    "upper",
    "split",
    "join",
    "replace",
    "get",
    "items",
    "values",
    "keys",
    "append",
    "extend",
    "pop",
    "format",
}


@dataclass
class FunctionInfo:
    name: str
    file: str
    lineno: int
    calls: list[str] = field(default_factory=list)


@dataclass
class ParsedRepo:
    files: list[str] = field(default_factory=list)
    imports: list[tuple[str, str]] = field(default_factory=list)
    functions: list[FunctionInfo] = field(default_factory=list)


def _extract_call_name(node: ast.AST) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def parse_repository(repo_dir: str | Path) -> ParsedRepo:
    root = Path(repo_dir).resolve()
    parsed = ParsedRepo()

    py_files = sorted(
        p for p in root.rglob("*.py") if "__pycache__" not in p.parts and ".venv" not in p.parts
    )

    for py_file in py_files:
        rel_path = py_file.relative_to(root).as_posix()
        parsed.files.append(rel_path)

        source = py_file.read_text(encoding="utf-8-sig")
        tree = ast.parse(source, filename=rel_path)

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    parsed.imports.append((rel_path, alias.name.split(".")[0]))
            elif isinstance(node, ast.ImportFrom) and node.module:
                parsed.imports.append((rel_path, node.module.split(".")[0]))

        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                calls: list[str] = []
                for sub in ast.walk(node):
                    if isinstance(sub, ast.Call):
                        callee = _extract_call_name(sub.func)
                        if callee and callee not in NOISE_CALLS and callee not in calls:
                            calls.append(callee)
                parsed.functions.append(
                    FunctionInfo(
                        name=node.name,
                        file=rel_path,
                        lineno=node.lineno,
                        calls=calls,
                    )
                )

    return parsed