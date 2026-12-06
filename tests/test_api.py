import io
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

import api.server as server
from core.store import init_db

client = TestClient(server.app)


def _make_zip_bytes(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, content in files.items():
            zf.writestr(name, content)
    return buf.getvalue()


class _FakeGraphDB:
    def clear_graph(self, session_id: str = "default") -> None:
        pass

    def ingest_repo(self, parsed, session_id: str = "default") -> None:
        pass

    def get_graph(self, session_id: str = "default") -> dict:
        return {
            "nodes": [{"id": "1", "labels": ["File"], "props": {"path": "math_utils.py"}}],
            "edges": [],
        }

    def close(self) -> None:
        pass


def test_health_endpoint():
    res = client.get("/")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_upload_rejects_non_zip():
    res = client.post(
        "/repo/upload",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert res.status_code == 400
    assert "zip" in res.json()["detail"].lower()


def test_upload_rejects_corrupt_zip():
    res = client.post(
        "/repo/upload",
        files={"file": ("broken.zip", b"not-a-real-zip", "application/zip")},
    )
    assert res.status_code == 400
    assert "corrupted" in res.json()["detail"].lower()


def test_upload_rejects_syntax_error_cleanly():
    bad_zip = _make_zip_bytes({"bad.py": "def broken(:\n    pass\n"})
    res = client.post(
        "/repo/upload",
        files={"file": ("bad.zip", bad_zip, "application/zip")},
    )
    assert res.status_code == 400
    assert "syntax error" in res.json()["detail"].lower()


def test_full_happy_path_and_approval_gate(monkeypatch, tmp_path: Path):
    init_db()
    monkeypatch.setattr(server, "CodeGraphDB", _FakeGraphDB)

    # 1. Upload valid repo (including UTF-8 BOM to test BOM stripping)
    good_zip = _make_zip_bytes(
        {
            "math_utils.py": "\ufeffdef add(a, b):\n    return a + b\n",
            "test_math.py": "from math_utils import add\ndef test_add():\n    assert add(2, 3) == 5\n",
        }
    )
    up = client.post(
        "/repo/upload",
        files={"file": ("good.zip", good_zip, "application/zip")},
    )
    assert up.status_code == 200
    session_id = up.json()["session_id"]
    assert up.json()["files_count"] == 2

    # 2. Fetch isolated graph
    graph_res = client.get(f"/repo/graph?session_id={session_id}")
    assert graph_res.status_code == 200
    assert len(graph_res.json()["nodes"]) == 1

    # 3. Export MUST be blocked before refactoring & approval
    blocked_export = client.get(f"/refactor/export?session_id={session_id}")
    assert blocked_export.status_code == 400

    # 4. Mock LangGraph invocation so test runs fast & offline
    fake_work_dir = tmp_path / "refactored_work"
    fake_work_dir.mkdir()
    (fake_work_dir / "math_utils.py").write_text(
        "def add(a: int, b: int) -> int:\n    return a + b\n", encoding="utf-8"
    )

    class _FakeRefactorApp:
        def invoke(self, state: dict) -> dict:
            return {
                "work_dir": str(fake_work_dir),
                "test_passed": True,
                "retry_count": 1,
                "impacted_files": ["math_utils.py"],
                "plan": "1. Add type hints to add().",
                "updated_files": {
                    "math_utils.py": "def add(a: int, b: int) -> int:\n    return a + b"
                },
                "error_log": "",
                "complexity_before": {},
                "complexity_after": {},
            }

    monkeypatch.setattr(server, "refactor_app", _FakeRefactorApp())

    # 5. Start non-blocking job (202 Accepted)
    run_res = client.post(
        "/refactor/run",
        json={
            "session_id": session_id,
            "target_function": "add",
            "goal": "Add type hints to add().",
        },
    )
    assert run_res.status_code == 202
    job_id = run_res.json()["job_id"]

    # 6. Poll job status
    job_res = client.get(f"/refactor/jobs/{job_id}")
    assert job_res.status_code == 200
    assert job_res.json()["status"] == "completed"
    assert job_res.json()["result"]["test_passed"] is True

    # 7. Reject first -> export must stay locked
    rej = client.post(
        "/refactor/decision",
        json={"session_id": session_id, "decision": "reject"},
    )
    assert rej.status_code == 200
    assert client.get(f"/refactor/export?session_id={session_id}").status_code == 400

    # 8. Approve -> export must return a valid ZIP
    app_res = client.post(
        "/refactor/decision",
        json={"session_id": session_id, "decision": "approve"},
    )
    assert app_res.status_code == 200
    exp = client.get(f"/refactor/export?session_id={session_id}")
    assert exp.status_code == 200
    assert exp.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
        assert "math_utils.py" in zf.namelist()