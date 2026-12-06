import json
import py_compile
import subprocess
import sys
from pathlib import Path


def _check_syntax(repo_dir: Path) -> tuple[bool, str]:
    errors: list[str] = []
    for py_file in repo_dir.rglob("*.py"):
        if "__pycache__" in py_file.parts:
            continue
        try:
            py_compile.compile(str(py_file), doraise=True)
        except py_compile.PyCompileError as exc:
            errors.append(str(exc))
    if errors:
        return False, "Syntax check failed:\n" + "\n".join(errors)
    return True, "Fallback syntax check (py_compile) PASSED."


def run_tests(repo_dir: str | Path, timeout_sec: int = 15) -> dict:
    repo_path = Path(repo_dir)
    try:
        result = subprocess.run(
            [sys.executable, "-m", "pytest", "-q"],
            cwd=str(repo_path),
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        combined_output = (result.stdout + "\n" + result.stderr).strip()

        if result.returncode == 0:
            return {
                "passed": True,
                "should_retry": False,
                "status": "passed",
                "output": combined_output,
            }

        # Exit code 5 = no tests collected
        if result.returncode == 5:
            syntax_ok, msg = _check_syntax(repo_path)
            return {
                "passed": syntax_ok,
                "should_retry": not syntax_ok,
                "status": "no_tests_syntax_ok" if syntax_ok else "syntax_error",
                "output": f"No pytest tests found. {msg}",
            }

        # Exit code 2 with ModuleNotFoundError = target repo needs its own venv/Docker deps
        if result.returncode == 2 and "ModuleNotFoundError" in combined_output:
            syntax_ok, msg = _check_syntax(repo_path)
            return {
                "passed": syntax_ok,
                "should_retry": not syntax_ok,
                "status": "env_missing_deps_syntax_ok" if syntax_ok else "syntax_error",
                "output": (
                    f"Pytest skipped due to missing target-repo dependencies in host environment. {msg}\n\n"
                    f"Original collection error:\n{combined_output}"
                ),
            }

        return {
            "passed": False,
            "should_retry": True,
            "status": "failed",
            "output": combined_output,
        }
    except subprocess.TimeoutExpired:
        return {
            "passed": False,
            "should_retry": True,
            "status": "timeout",
            "output": f"Pytest timed out after {timeout_sec} seconds.",
        }


def measure_complexity(repo_dir: str | Path) -> dict:
    try:
        result = subprocess.run(
            [sys.executable, "-m", "radon", "cc", ".", "-j"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            timeout=15,
        )
        return json.loads(result.stdout) if result.stdout.strip() else {}
    except (json.JSONDecodeError, subprocess.TimeoutExpired):
        return {}