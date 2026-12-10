import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import TypedDict

from dotenv import load_dotenv
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph

from core.ast_parser import parse_repository
from core.graph_db import CodeGraphDB
from core.store import update_job
from core.verifier import measure_complexity, run_tests

load_dotenv()


def _get_llm() -> ChatOpenAI:
    api_key = os.getenv("WIRO_API_KEY", "").strip()
    api_secret = os.getenv("WIRO_API_SECRET", "").strip()
    model = os.getenv("WIRO_MODEL", "openai/gpt-5-4-nano").strip()
    base_url = os.getenv("WIRO_BASE_URL", "https://llm.wiro.ai/v1").strip()
    token = f"{api_key}:{api_secret}" if api_secret else api_key
    return ChatOpenAI(
        model=model,
        api_key=token,
        base_url=base_url,
        temperature=0.1,
    )


def _strip_code_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        cleaned = "\n".join(
            lines[1:-1] if len(lines) > 1 and lines[-1].startswith("```") else lines[1:]
        )
    return cleaned.strip()


def _report_progress(state: dict, message: str) -> None:
    print(message)
    job_id = state.get("job_id")
    if job_id:
        update_job(job_id, status="running", step_message=message)


class RefactorState(TypedDict, total=False):
    session_id: str
    job_id: str
    repo_dir: str
    work_dir: str
    goal: str
    target_function: str
    caller_files: list[str]
    impacted_files: list[str]
    plan: str
    updated_files: dict[str, str]
    test_passed: bool
    should_retry: bool
    error_log: str
    retry_count: int
    complexity_before: dict
    complexity_after: dict


def planner_node(state: RefactorState) -> dict:
    session_id = state.get("session_id", "default")
    target_fn = (state.get("target_function") or "").strip()
    repo_wide = target_fn in ("", "__all__", "auto")

    _report_progress(
        state,
        f"[Planner] Querying Neo4j graph for {'repo-wide scope' if repo_wide else target_fn}...",
    )

    db = CodeGraphDB()
    try:
        callers = [] if repo_wide else db.get_callers_of(target_fn, session_id=session_id)
    finally:
        db.close()

    repo_root = Path(state["repo_dir"]).resolve()
    work_dir = Path(tempfile.mkdtemp(prefix="refactor_run_"))
    shutil.copytree(repo_root, work_dir, dirs_exist_ok=True)

    caller_files = sorted({c["caller_file"] for c in callers})

    if repo_wide:
        impacted = sorted(
            f.relative_to(repo_root).as_posix()
            for f in repo_root.rglob("*.py")
            if not f.name.startswith("test_") and "__pycache__" not in f.parts
        )
    else:
        impacted = sorted(
            set(caller_files)
            | {
                f.relative_to(repo_root).as_posix()
                for f in repo_root.rglob("*.py")
                if not f.name.startswith("test_")
                and "__pycache__" not in f.parts
                and target_fn in f.read_text(encoding="utf-8-sig")
            }
        )

    _report_progress(
        state,
        f"[Planner] Drafting refactoring plan for {len(impacted)} impacted file(s)...",
    )

    llm = _get_llm()
    prompt = (
        "You are a Software Architect planning a safe Python refactoring.\n"
        f"Goal: {state['goal']}\n"
        f"Target scope: {'Repository-wide hygiene' if repo_wide else target_fn}\n"
        f"Graph callers: {json.dumps(callers)}\n"
        f"Impacted source files: {impacted}\n"
        "Give a concise numbered checklist of minimal, surgical changes that preserve behavior. "
        "Keep changes confined to the file defining the target function and preserve its signature and return type. "
        "Do not suggest modifying caller files, adding wrapper helpers in callers, adding unit tests into production files, or stubbing missing imports."
    )
    plan = str(llm.invoke(prompt).content)

    return {
        "work_dir": str(work_dir),
        "caller_files": caller_files,
        "impacted_files": impacted,
        "plan": plan,
        "complexity_before": measure_complexity(work_dir),
        "retry_count": 0,
        "should_retry": False,
        "error_log": "",
    }


def coder_node(state: RefactorState) -> dict:
    llm = _get_llm()
    work_dir = Path(state["work_dir"])
    attempt = state.get("retry_count", 0) + 1
    target_fn = (state.get("target_function") or "").strip()
    repo_wide = target_fn in ("", "__all__", "auto")
    error_log = (state.get("error_log") or "").strip()
    updated: dict[str, str] = {}

    files_to_edit = state["impacted_files"]
    if not repo_wide and target_fn and not error_log:
        defining_files = [
            rel_path
            for rel_path in state["impacted_files"]
            if f"def {target_fn}(" in (work_dir / rel_path).read_text(encoding="utf-8-sig")
            or f"class {target_fn}" in (work_dir / rel_path).read_text(encoding="utf-8-sig")
        ]
        if defining_files:
            files_to_edit = defining_files

    for rel_path in files_to_edit:
        _report_progress(state, f"[Coder] Editing {rel_path} (attempt {attempt})...")
        file_path = work_dir / rel_path
        current_code = file_path.read_text(encoding="utf-8-sig")
        prompt = (
            "You are a Python developer executing a surgical refactoring.\n"
            f"Refactoring Goal: {state['goal']}\n"
            f"Architecture Plan:\n{state['plan']}\n"
            f"Previous Pytest Failure Output (fix this if non-empty):\n{error_log or 'None'}\n\n"
            "STRICT RULES:\n"
            "- Make ONLY the minimal changes needed for the refactoring goal.\n"
            "- Only modify the target function's definition file; NEVER edit caller files or add defensive wrapper helpers in callers unless the target signature changed.\n"
            "- Keep the target function's signature, parameters, and return type completely unchanged.\n"
            "- Keep total cyclomatic complexity lower than or equal to the original file.\n"
            "- Preserve all existing string literals, Unicode text, imports, and unrelated functions verbatim.\n"
            "- NEVER add unit tests or test_* functions into production source files.\n"
            "- NEVER add fake sys.modules stubs or try/except import fallbacks for missing packages.\n"
            "- Output ONLY valid Python code for this entire file. No markdown fences or commentary.\n\n"
            f"File path: {rel_path}\n"
            f"```python\n{current_code}\n```"
        )
        new_code = _strip_code_fences(str(llm.invoke(prompt).content))
        file_path.write_text(new_code + "\n", encoding="utf-8")
        updated[rel_path] = new_code

    return {"updated_files": updated}


def reviewer_node(state: RefactorState) -> dict:
    work_dir = Path(state["work_dir"])
    next_retry = state.get("retry_count", 0) + 1
    _report_progress(state, f"[Reviewer] Running pytest & radon checks (attempt {next_retry}/3)...")

    test_res = run_tests(work_dir)
    passed = bool(test_res["passed"])

    return {
        "test_passed": passed,
        "should_retry": bool(test_res.get("should_retry", not passed)),
        "error_log": "" if test_res.get("status") == "passed" else test_res["output"],
        "retry_count": next_retry,
        "complexity_after": measure_complexity(work_dir),
    }


def should_continue(state: RefactorState) -> str:
    if not state.get("should_retry", False) or state.get("retry_count", 0) >= 3:
        return END
    return "coder"


def build_refactor_app():
    graph = StateGraph(RefactorState)
    graph.add_node("planner", planner_node)
    graph.add_node("coder", coder_node)
    graph.add_node("reviewer", reviewer_node)

    graph.set_entry_point("planner")
    graph.add_edge("planner", "coder")
    graph.add_edge("coder", "reviewer")
    graph.add_conditional_edges("reviewer", should_continue, {"coder": "coder", END: END})
    return graph.compile()


if __name__ == "__main__":
    parsed = parse_repository("sample_repo")
    db = CodeGraphDB()
    try:
        db.clear_graph("cli_test")
        db.ingest_repo(parsed, "cli_test")
    finally:
        db.close()

    app = build_refactor_app()
    final_state = app.invoke(
        {
            "session_id": "cli_test",
            "repo_dir": "sample_repo",
            "goal": "Refactor calculate_total cleanly while keeping existing callers and tests passing.",
            "target_function": "calculate_total",
        }
    )
    print("Tests Passed:", final_state["test_passed"])
    print("Retries Used:", final_state["retry_count"])
    print("Modified Files:", list(final_state["updated_files"].keys()))