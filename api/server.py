import difflib
import io
import tempfile
import time
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Literal

from fastapi import BackgroundTasks, FastAPI, File, HTTPException, Query, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from agents.refactor_graph import build_refactor_app
from core.ast_parser import parse_repository
from core.graph_db import CodeGraphDB
from core.store import create_job, create_session, get_job, get_session, init_db, update_job, update_session

init_db()

app = FastAPI(title="Graph-RAG Refactoring API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

refactor_app = build_refactor_app()

# --- Public Demo Guardrails ---
MAX_ZIP_BYTES = 5 * 1024 * 1024  # 5 MB max upload
RATE_WINDOW_SEC = 3600           # 1 hour window
UPLOAD_LIMIT_PER_HOUR = 100
REFACTOR_LIMIT_PER_HOUR = 100

_rate_buckets: dict[str, list[float]] = defaultdict(list)

# --- Built-in 1-Click Sample Python Repo ---
SAMPLE_REPO_FILES: dict[str, str] = {
    "pricing.py": '''def apply_discount(subtotal: float, tier: str, coupon_code: str = "") -> float:
    """Apply membership tier and optional coupon discounts."""
    if subtotal <= 0:
        return 0.0

    discount = 0.0
    if tier == "gold":
        if subtotal >= 200:
            discount = 0.20
        else:
            discount = 0.15
    elif tier == "silver":
        if subtotal >= 200:
            discount = 0.12
        else:
            discount = 0.08
    elif tier == "bronze":
        discount = 0.05
    else:
        discount = 0.0

    total = subtotal * (1.0 - discount)

    if coupon_code:
        code = coupon_code.strip().upper()
        if code == "WELCOME10":
            total -= 10.0
        elif code == "SAVE20" and subtotal >= 100:
            total -= 20.0

    return round(max(total, 0.0), 2)


def calculate_tax(amount: float, region: str) -> float:
    """Calculate regional sales tax."""
    rates = {"US": 0.07, "EU": 0.20, "IN": 0.18}
    rate = rates.get(region.upper(), 0.05)
    return round(amount * rate, 2)
''',
    "checkout.py": '''from pricing import apply_discount, calculate_tax


def process_order(items: list[float], tier: str, region: str, coupon_code: str = "") -> dict[str, float]:
    """Compute final order breakdown using pricing helpers."""
    subtotal = round(sum(items), 2)
    discounted = apply_discount(subtotal, tier, coupon_code)
    tax = calculate_tax(discounted, region)
    return {
        "subtotal": subtotal,
        "discounted": discounted,
        "tax": tax,
        "final_total": round(discounted + tax, 2),
    }
''',
    "test_checkout.py": '''from checkout import process_order
from pricing import apply_discount


def test_gold_tier_with_coupon():
    result = process_order([120.0, 100.0], tier="gold", region="US", coupon_code="SAVE20")
    assert result["subtotal"] == 220.0
    assert result["discounted"] == 156.0
    assert result["tax"] == 10.92
    assert result["final_total"] == 166.92


def test_silver_tier_welcome_coupon():
    result = process_order([50.0, 50.0], tier="silver", region="IN", coupon_code="WELCOME10")
    assert result["discounted"] == 82.0
    assert result["tax"] == 14.76
    assert result["final_total"] == 96.76


def test_zero_subtotal_never_negative():
    assert apply_discount(0.0, tier="gold", coupon_code="WELCOME10") == 0.0
''',
}


def _get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _enforce_rate_limit(request: Request, action: str, limit: int) -> None:
    ip = _get_client_ip(request)
    key = f"{action}:{ip}"
    now = time.time()
    recent = [ts for ts in _rate_buckets[key] if now - ts < RATE_WINDOW_SEC]
    if len(recent) >= limit:
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded ({limit} {action} requests per hour). Please try again later.",
        )
    recent.append(now)
    _rate_buckets[key] = recent


def _ingest_repo_directory(repo_root: Path) -> dict:
    try:
        parsed = parse_repository(repo_root)
    except SyntaxError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Syntax error in {exc.filename or 'repository'} at line {exc.lineno}: {exc.msg}",
        ) from exc
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Encoding error while reading source files: {exc.reason}",
        ) from exc

    session_id = create_session(str(repo_root))

    db = CodeGraphDB()
    try:
        db.clear_graph(session_id)
        db.ingest_repo(parsed, session_id)
    finally:
        db.close()

    return {
        "session_id": session_id,
        "repo_dir": str(repo_root),
        "files_count": len(parsed.files),
        "functions_count": len(parsed.functions),
        "files": parsed.files,
        "functions": [
            {"name": fn.name, "file": fn.file, "lineno": fn.lineno, "calls": fn.calls}
            for fn in parsed.functions
        ],
    }


class RefactorRequest(BaseModel):
    session_id: str
    goal: str
    target_function: str = "auto"


class ApprovalDecision(BaseModel):
    session_id: str
    decision: Literal["approve", "reject"]
    feedback: str = ""


def _execute_refactor_job(job_id: str, session_id: str, repo_dir: str, goal: str, target_function: str) -> None:
    try:
        update_job(job_id, status="running", step_message="Starting multi-agent workflow...")
        result = refactor_app.invoke(
            {
                "session_id": session_id,
                "job_id": job_id,
                "repo_dir": repo_dir,
                "goal": goal,
                "target_function": target_function,
            }
        )

        update_session(
            session_id,
            pending_work_dir=result.get("work_dir"),
            approved_work_dir="",
            approval_status="pending_review",
        )

        diffs: dict[str, str] = {}
        base_path = Path(repo_dir)
        for rel_file, new_content in result.get("updated_files", {}).items():
            orig_file = base_path / rel_file
            old_lines = (
                orig_file.read_text(encoding="utf-8-sig").splitlines(keepends=True)
                if orig_file.exists()
                else []
            )
            new_lines = (new_content + "\n").splitlines(keepends=True)
            diffs[rel_file] = "".join(
                difflib.unified_diff(old_lines, new_lines, fromfile=f"a/{rel_file}", tofile=f"b/{rel_file}")
            )

        payload = {
            "session_id": session_id,
            "approval_status": "pending_review",
            "test_passed": result.get("test_passed", False),
            "retry_count": result.get("retry_count", 0),
            "impacted_files": result.get("impacted_files", []),
            "plan": result.get("plan", ""),
            "diffs": diffs,
            "error_log": result.get("error_log", ""),
            "complexity_before": result.get("complexity_before", {}),
            "complexity_after": result.get("complexity_after", {}),
        }
        update_job(job_id, status="completed", step_message="Finished. Ready for human review.", result=payload)
    except Exception as exc:
        update_job(job_id, status="failed", step_message="Job failed.", error=str(exc))


@app.get("/")
def root():
    return {
        "status": "ok",
        "service": "Graph-RAG Refactoring API",
        "docs": "/docs",
    }


@app.post("/repo/load-sample")
def load_sample_repo(request: Request):
    _enforce_rate_limit(request, "upload", UPLOAD_LIMIT_PER_HOUR)

    sample_dir = Path(tempfile.mkdtemp(prefix="sample_repo_"))
    for filename, content in SAMPLE_REPO_FILES.items():
        (sample_dir / filename).write_text(content, encoding="utf-8")

    return _ingest_repo_directory(sample_dir)


@app.post("/repo/upload")
async def upload_repo(request: Request, file: UploadFile = File(...)):
    _enforce_rate_limit(request, "upload", UPLOAD_LIMIT_PER_HOUR)

    if not file.filename or not file.filename.endswith(".zip"):
        raise HTTPException(status_code=400, detail="Please upload a .zip archive of a Python repo.")

    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_ZIP_BYTES:
        raise HTTPException(status_code=413, detail="ZIP archive exceeds the 5 MB limit.")

    extract_dir = Path(tempfile.mkdtemp(prefix="uploaded_repo_"))
    zip_path = extract_dir / "repo.zip"
    zip_path.write_bytes(raw_bytes)

    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir / "src")
    except zipfile.BadZipFile as exc:
        raise HTTPException(status_code=400, detail="Invalid or corrupted .zip file.") from exc

    src_root = extract_dir / "src"
    subdirs = [p for p in src_root.iterdir() if p.is_dir() and not p.name.startswith(".")]
    repo_root = subdirs[0] if len(subdirs) == 1 and not list(src_root.glob("*.py")) else src_root

    return _ingest_repo_directory(repo_root)


@app.get("/repo/graph")
def get_graph(session_id: str = Query(..., description="Session ID returned by /repo/upload")):
    session = get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found.")

    db = CodeGraphDB()
    try:
        return db.get_graph(session_id)
    finally:
        db.close()


@app.post("/refactor/run", status_code=status.HTTP_202_ACCEPTED)
def run_refactor(req: RefactorRequest, request: Request, background_tasks: BackgroundTasks):
    _enforce_rate_limit(request, "refactor", REFACTOR_LIMIT_PER_HOUR)

    session = get_session(req.session_id)
    if not session or not Path(session["repo_dir"]).exists():
        raise HTTPException(status_code=404, detail="Session not found or workspace expired. Upload repo again.")

    job_id = create_job(req.session_id)
    background_tasks.add_task(
        _execute_refactor_job,
        job_id,
        req.session_id,
        session["repo_dir"],
        req.goal,
        req.target_function,
    )
    return {
        "job_id": job_id,
        "session_id": req.session_id,
        "status": "queued",
        "step_message": "Queued for Planner agent...",
    }


@app.get("/refactor/jobs/{job_id}")
def get_refactor_job(job_id: str):
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job


@app.post("/refactor/decision")
def decide_refactor(payload: ApprovalDecision):
    session = get_session(payload.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found.")

    pending_dir = session.get("pending_work_dir")
    if not pending_dir or not Path(pending_dir).exists():
        raise HTTPException(status_code=400, detail="No pending refactoring run to approve or reject.")

    if payload.decision == "approve":
        update_session(
            payload.session_id,
            approved_work_dir=pending_dir,
            approval_status="approved",
        )
        return {"status": "approved", "ready_to_export": True}

    update_session(
        payload.session_id,
        approved_work_dir="",
        approval_status="rejected",
    )
    return {
        "status": "rejected",
        "ready_to_export": False,
        "feedback": payload.feedback or "Changes rejected by reviewer.",
    }


@app.get("/refactor/export")
def export_refactored(session_id: str = Query(..., description="Session ID to export")):
    session = get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found.")

    if session.get("approval_status") != "approved":
        raise HTTPException(
            status_code=400,
            detail="Approve the proposed diff via POST /refactor/decision before exporting.",
        )

    work_dir = session.get("approved_work_dir")
    if not work_dir or not Path(work_dir).exists():
        raise HTTPException(status_code=400, detail="No approved refactored workspace available.")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        root = Path(work_dir)
        for p in root.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts:
                zf.write(p, arcname=p.relative_to(root).as_posix())
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename=refactored_{session_id}.zip"},
    )