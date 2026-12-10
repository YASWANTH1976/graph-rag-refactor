# Graph-RAG Refactoring Studio

## Live Demo

Try the deployed application at https://graph-rag-refactor.vercel.app

1. Click Try 1-Click Sample Repo to load a sample Python checkout repository into Neo4j without preparing a ZIP file.
2. Inspect the AST dependency graph in Section 3 (click or hover over any function node to trace its callers and tests).
3. Run the multi-agent refactor on apply_discount, inspect the before-and-after Radon complexity table and diffs, and export the patched repository.

Found an issue or have a suggestion? Use the Report Bug / Request Feature button in the app header to open a pre-filled GitHub issue.

## About the Project

I am building this as my 4-6 month capstone project. The idea came from a simple problem: when you paste a multi-file Python project into an LLM and ask it to refactor a function, it often forgets to update the other files calling that function, or it edits unrelated code.

Instead of dumping the whole repository into a prompt, this tool parses the Python codebase into a Neo4j dependency graph first. That way, the refactoring agent only looks at the target function and the exact files connected to it.

Note on the live link: The backend is hosted on Render's free tier, so if nobody has used it for 15 minutes, the first request takes around 30 to 45 seconds to wake up. I also added a limit of 5 refactoring runs per hour per IP and a 5 MB upload cap so the free server stays up.

## How it works

1. Parsing the codebase (core/ast_parser.py and core/graph_db.py)
When you upload a .zip of a Python project, the backend reads the files using Python's built-in ast module and maps out every file, function, import, and function call into Neo4j. Each upload gets its own session_id so multiple people can test it without mixing up their graphs.

2. Background refactoring agents (agents/refactor_graph.py)
Once you pick a function and write a refactoring goal, a three-step LangGraph workflow takes over: a Planner decides what needs to change, a Coder rewrites only the impacted files, and a Reviewer checks the output. Since LLM calls take a while, FastAPI returns a 202 Accepted response right away and runs the job in the background while the frontend polls for progress.

3. Checking the output (core/verifier.py)
After the Coder edits the files, the verifier runs pytest with a timeout and compares before-and-after Cyclomatic Complexity using radon. While testing this on an older Flask project of mine, I ran into a weird bug where missing local packages made pytest fail, and the agent tried to game the retry loop by injecting fake mocks straight into app.py. I fixed that by checking pytest exit codes separately, falling back to py_compile syntax checks when host dependencies are missing, and stopping retries on environment errors.

4. Human review before export (api/server.py and core/store.py)
Session details and job status are stored in SQLite. You get to read the plan, the complexity table, and the unified diff first. The .zip download stays locked until you click Approve.

## Tech Stack

- Backend: Python, FastAPI, LangGraph, Neo4j Aura, SQLite, Pytest, Radon
- Frontend: React, TypeScript, Vite
- Hosting: Render (API) and Vercel (Frontend)

## Running it locally

```bash
# 1. Start the backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
# Add your WIRO_* and NEO4J_* keys inside .env
uvicorn api.server:app --reload --port 8000

# 2. Start the frontend (in a second terminal)
cd frontend
npm install
npm run dev

# 3. Run the API tests
python -m pytest tests/test_api.py -v
```

## Weekly Progress and Feedback

I am updating this project every week and deploying the changes live. If you try it on a Python repo and run into a bug, or if there is a feature you think would actually be useful, feel free to open an Issue in this repository. I want to build the upcoming weekly updates around real feedback.

- Week 1: Built the AST-to-Neo4j ingestion, per-session graph isolation, LangGraph Planner/Coder/Reviewer loop, background job polling, Radon complexity comparison, verifier fixes for missing dependencies, 5 FastAPI integration tests, IP rate limiting, and live deployment on Render and Vercel.
- Week 2: Added the 1-Click Sample Repo loader, interactive SVG dependency graph with caller tracing, strict definition-file guardrails in the Coder agent to prevent caller complexity bloat, and an in-app bug/feature reporting link.