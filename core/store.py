import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DB_PATH = Path(__file__).resolve().parent.parent / "refactor_state.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                session_id TEXT PRIMARY KEY,
                repo_dir TEXT NOT NULL,
                pending_work_dir TEXT,
                approved_work_dir TEXT,
                approval_status TEXT NOT NULL DEFAULT 'none',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                status TEXT NOT NULL,
                step_message TEXT NOT NULL DEFAULT '',
                result_json TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(session_id)
            )
            """
        )


def create_session(repo_dir: str) -> str:
    session_id = uuid.uuid4().hex[:12]
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO sessions (session_id, repo_dir, approval_status, created_at)
            VALUES (?, ?, 'none', ?)
            """,
            (session_id, repo_dir, now),
        )
    return session_id


def get_session(session_id: str) -> dict[str, Any] | None:
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM sessions WHERE session_id = ?", (session_id,)
        ).fetchone()
        return dict(row) if row else None


def update_session(
    session_id: str,
    *,
    pending_work_dir: str | None = None,
    approved_work_dir: str | None = None,
    approval_status: str | None = None,
) -> None:
    current = get_session(session_id)
    if not current:
        return
    with _connect() as conn:
        conn.execute(
            """
            UPDATE sessions
            SET pending_work_dir = ?, approved_work_dir = ?, approval_status = ?
            WHERE session_id = ?
            """,
            (
                pending_work_dir if pending_work_dir is not None else current["pending_work_dir"],
                approved_work_dir if approved_work_dir is not None else current["approved_work_dir"],
                approval_status if approval_status is not None else current["approval_status"],
                session_id,
            ),
        )


def create_job(session_id: str) -> str:
    job_id = uuid.uuid4().hex[:12]
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO jobs (job_id, session_id, status, step_message, created_at)
            VALUES (?, ?, 'queued', 'Queued for Planner agent...', ?)
            """,
            (job_id, session_id, now),
        )
    return job_id


def update_job(
    job_id: str,
    *,
    status: str | None = None,
    step_message: str | None = None,
    result: dict[str, Any] | None = None,
    error: str | None = None,
) -> None:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        if not row:
            return
        conn.execute(
            """
            UPDATE jobs
            SET status = ?, step_message = ?, result_json = ?, error = ?
            WHERE job_id = ?
            """,
            (
                status if status is not None else row["status"],
                step_message if step_message is not None else row["step_message"],
                json.dumps(result) if result is not None else row["result_json"],
                error if error is not None else row["error"],
                job_id,
            ),
        )


def get_job(job_id: str) -> dict[str, Any] | None:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        if not row:
            return None
        data = dict(row)
        data["result"] = json.loads(data["result_json"]) if data["result_json"] else None
        del data["result_json"]
        return data