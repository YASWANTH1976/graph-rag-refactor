import { useEffect, useRef, useState } from "react";

const API_BASE = (import.meta.env.VITE_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

interface GraphNode {
  id: string;
  labels: string[];
  props: Record<string, unknown>;
}

interface GraphEdge {
  source: string;
  target: string;
  type: string;
}

interface ComplexityEntry {
  name: string;
  complexity: number;
  rank: string;
  lineno: number;
}

type ComplexityMap = Record<string, ComplexityEntry[]>;

interface RefactorResult {
  session_id: string;
  approval_status: string;
  test_passed: boolean;
  retry_count: number;
  impacted_files: string[];
  plan: string;
  diffs: Record<string, string>;
  error_log: string;
  complexity_before: ComplexityMap;
  complexity_after: ComplexityMap;
}

interface ComplexityRow {
  file: string;
  name: string;
  before: string;
  after: string;
  delta: string;
}

function buildComplexityRows(
  beforeMap: ComplexityMap = {},
  afterMap: ComplexityMap = {}
): ComplexityRow[] {
  const rows: ComplexityRow[] = [];
  const allFiles = Array.from(
    new Set([...Object.keys(beforeMap), ...Object.keys(afterMap)])
  ).sort();

  for (const file of allFiles) {
    if (file.startsWith("test_")) continue;
    const beforeEntries = beforeMap[file] || [];
    const afterEntries = afterMap[file] || [];
    const fnNames = Array.from(
      new Set([
        ...beforeEntries.map((e) => e.name),
        ...afterEntries.map((e) => e.name),
      ])
    );

    for (const name of fnNames) {
      const b = beforeEntries.find((e) => e.name === name);
      const a = afterEntries.find((e) => e.name === name);
      let delta = "—";
      if (b && a) {
        const diff = a.complexity - b.complexity;
        delta = diff === 0 ? "0" : diff > 0 ? `+${diff}` : `${diff}`;
      }
      rows.push({
        file,
        name,
        before: b ? `${b.complexity} (${b.rank})` : "—",
        after: a ? `${a.complexity} (${a.rank})` : "—",
        delta,
      });
    }
  }
  return rows;
}

function DiffViewer({ diffText }: { diffText: string }) {
  if (!diffText) {
    return <div style={{ color: "#94a3b8", fontSize: 13 }}>(No changes in this file)</div>;
  }
  return (
    <pre
      style={{
        background: "#020617",
        border: "1px solid #1e293b",
        borderRadius: 8,
        padding: 12,
        overflowX: "auto",
        fontSize: 13,
        lineHeight: 1.5,
        margin: "8px 0 0 0",
      }}
    >
      {diffText.split("\n").map((line, i) => {
        let color = "#cbd5e1";
        let bg = "transparent";
        if (line.startsWith("+") && !line.startsWith("+++")) {
          color = "#86efac";
          bg = "rgba(34, 197, 94, 0.12)";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          color = "#fca5a5";
          bg = "rgba(239, 68, 68, 0.12)";
        } else if (line.startsWith("@@")) {
          color = "#7dd3fc";
        }
        return (
          <div key={i} style={{ color, background: bg, padding: "0 6px" }}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function PlanViewer({ text }: { text: string }) {
  const renderInline = (line: string) =>
    line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, idx) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={idx} style={{ color: "#f8fafc" }}>
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code
            key={idx}
            style={{
              background: "#1e293b",
              color: "#7dd3fc",
              padding: "1px 5px",
              borderRadius: 4,
              fontSize: 12,
            }}
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return <span key={idx}>{part}</span>;
    });

  return (
    <div
      style={{
        background: "#0f172a",
        border: "1px solid #1e293b",
        borderRadius: 8,
        padding: 16,
        fontSize: 14,
        lineHeight: 1.65,
        color: "#cbd5e1",
        marginBottom: 16,
      }}
    >
      {text.split("\n").map((line, i) =>
        line.trim() === "" ? (
          <div key={i} style={{ height: 8 }} />
        ) : (
          <div
            key={i}
            style={{
              paddingLeft: line.trimStart().startsWith("-") ? 14 : 0,
            }}
          >
            {renderInline(line)}
          </div>
        )
      )}
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  background: "#111827",
  border: "1px solid #1f2937",
  borderRadius: 12,
  padding: 20,
  marginBottom: 20,
  boxShadow: "0 4px 20px rgba(0, 0, 0, 0.25)",
};

const btnPrimary: React.CSSProperties = {
  background: "#2563eb",
  color: "#fff",
  border: "none",
  borderRadius: 8,
  padding: "9px 16px",
  fontWeight: 600,
  cursor: "pointer",
};

const btnSecondary: React.CSSProperties = {
  background: "#1e293b",
  color: "#e2e8f0",
  border: "1px solid #334155",
  borderRadius: 8,
  padding: "9px 16px",
  fontWeight: 600,
  cursor: "pointer",
};

export default function App() {
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [uploadInfo, setUploadInfo] = useState<string>("No repository uploaded yet.");
  const [functionsList, setFunctionsList] = useState<{ name: string; file: string }[]>([]);
  const [targetFn, setTargetFn] = useState<string>("auto");
  const [goal, setGoal] = useState<string>(
    "Refactor target cleanly while preserving existing behavior and callers."
  );

  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);

  const [loading, setLoading] = useState<boolean>(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [refactorRes, setRefactorRes] = useState<RefactorResult | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  function stopPolling() {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  useEffect(() => {
    return () => stopPolling();
  }, []);

  async function refreshGraph(sid: string) {
    const res = await fetch(`${API_BASE}/repo/graph?session_id=${encodeURIComponent(sid)}`);
    if (res.ok) {
      const data = await res.json();
      setNodes(data.nodes || []);
      setEdges(data.edges || []);
    }
  }

  async function handleUpload() {
    if (!zipFile) return;
    stopPolling();
    setLoading(true);
    setRefactorRes(null);
    setActiveJobId(null);
    setStatusMsg("Parsing AST and ingesting isolated session graph into Neo4j...");
    try {
      const formData = new FormData();
      formData.append("file", zipFile);
      const res = await fetch(`${API_BASE}/repo/upload`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`Upload failed: ${data.detail || "Unknown error"}`);
        return;
      }
      setSessionId(data.session_id);
      setUploadInfo(
        `Session ${data.session_id} · ${data.files_count} files · ${data.functions_count} functions indexed`
      );
      setFunctionsList(data.functions || []);
      setTargetFn(data.functions?.length ? data.functions[0].name : "auto");
      await refreshGraph(data.session_id);
      setStatusMsg("Graph built and persisted. Ready to run refactoring.");
    } catch (err) {
      setStatusMsg(`Network error during upload: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }

  async function pollJobStatus(jobId: string) {
    try {
      const res = await fetch(`${API_BASE}/refactor/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) {
        stopPolling();
        setLoading(false);
        setStatusMsg("Failed to fetch job status.");
        return;
      }
      const job = await res.json();
      setStatusMsg(`[${job.status.toUpperCase()}] ${job.step_message}`);

      if (job.status === "completed") {
        stopPolling();
        setLoading(false);
        setRefactorRes(job.result);
        setStatusMsg("Refactoring complete. Review diffs and metrics below.");
      } else if (job.status === "failed") {
        stopPolling();
        setLoading(false);
        setStatusMsg(`Job failed: ${job.error || "Unknown error"}`);
      }
    } catch (err) {
      stopPolling();
      setLoading(false);
      setStatusMsg(`Polling error: ${String(err)}`);
    }
  }

  async function handleRunRefactor() {
    if (!sessionId) {
      setStatusMsg("Upload a repository first.");
      return;
    }
    if (!goal.trim()) return;

    stopPolling();
    setLoading(true);
    setRefactorRes(null);
    setStatusMsg("Submitting background refactoring job...");

    try {
      const res = await fetch(`${API_BASE}/refactor/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          target_function: targetFn.trim() || "auto",
          goal: goal.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoading(false);
        setStatusMsg(`Refactor start failed: ${data.detail || "Unknown error"}`);
        return;
      }

      setActiveJobId(data.job_id);
      setStatusMsg(`[QUEUED] Job ${data.job_id}: ${data.step_message}`);

      pollTimerRef.current = window.setInterval(() => {
        void pollJobStatus(data.job_id);
      }, 2000);
    } catch (err) {
      setLoading(false);
      setStatusMsg(`Network error starting job: ${String(err)}`);
    }
  }

  async function handleDecision(decision: "approve" | "reject") {
    if (!sessionId) return;
    const res = await fetch(`${API_BASE}/refactor/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, decision }),
    });
    const data = await res.json();
    if (res.ok && refactorRes) {
      setRefactorRes({ ...refactorRes, approval_status: data.status });
      setStatusMsg(
        decision === "approve"
          ? "Changes approved. You can now download the refactored .ZIP."
          : "Changes rejected. Export remains locked."
      );
    }
  }

  const nodeLabelMap = new Map<string, string>();
  nodes.forEach((n) => {
    const label =
      (n.props?.name as string) ||
      (n.props?.path as string) ||
      n.labels?.[0] ||
      n.id;
    nodeLabelMap.set(n.id, label);
  });

  const complexityRows = refactorRes
    ? buildComplexityRows(refactorRes.complexity_before, refactorRes.complexity_after)
    : [];

  return (
    <div style={{ maxWidth: 1120, margin: "0 auto", padding: "32px 20px 64px" }}>
      <header style={{ marginBottom: 28 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <span
            style={{
              background: "rgba(56, 189, 248, 0.15)",
              color: "#38bdf8",
              fontSize: 12,
              fontWeight: 700,
              padding: "4px 10px",
              borderRadius: 999,
            }}
          >
            GRAPH-RAG + MULTI-AGENT SYSTEM
          </span>
        </div>
        <h1 style={{ margin: 0, fontSize: 28, color: "#f8fafc" }}>
          Automated Software Refactoring Studio
        </h1>
        <p style={{ color: "#94a3b8", marginTop: 8 }}>
          Ingest a Python repository into Neo4j, scope changes by AST dependencies, verify with Pytest &amp; Radon, and approve diffs before export.
        </p>
      </header>

      <section style={cardStyle}>
        <h2 style={{ marginTop: 0, fontSize: 18, color: "#f1f5f9" }}>1. Repository Ingestion</h2>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="file"
            accept=".zip"
            onChange={(e) => setZipFile(e.target.files?.[0] || null)}
            style={{ color: "#cbd5e1" }}
          />
          <button
            onClick={handleUpload}
            disabled={!zipFile || loading}
            style={{ ...btnPrimary, opacity: !zipFile || loading ? 0.5 : 1 }}
          >
            Upload &amp; Build Graph
          </button>
        </div>
        <p style={{ marginTop: 12, marginBottom: 0, fontSize: 14, color: "#38bdf8" }}>{uploadInfo}</p>
      </section>

      <section style={cardStyle}>
        <h2 style={{ marginTop: 0, fontSize: 18, color: "#f1f5f9" }}>2. Refactoring Request</h2>
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 14, color: "#cbd5e1" }}>
            Target Scope:{" "}
            <select
              value={targetFn}
              onChange={(e) => setTargetFn(e.target.value)}
              style={{
                marginLeft: 8,
                background: "#0f172a",
                color: "#f8fafc",
                border: "1px solid #334155",
                borderRadius: 6,
                padding: "6px 10px",
              }}
            >
              <option value="auto">auto (repo-wide scan)</option>
              {functionsList.map((f, idx) => (
                <option key={`${f.file}-${f.name}-${idx}`} value={f.name}>
                  {f.name} ({f.file})
                </option>
              ))}
            </select>
          </label>
        </div>
        <textarea
          rows={3}
          style={{
            width: "100%",
            marginBottom: 12,
            background: "#0f172a",
            color: "#f8fafc",
            border: "1px solid #334155",
            borderRadius: 8,
            padding: 10,
            fontFamily: "inherit",
          }}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <button
            onClick={handleRunRefactor}
            disabled={loading || !sessionId}
            style={{ ...btnPrimary, opacity: loading || !sessionId ? 0.5 : 1 }}
          >
            {loading ? "Running Background Job..." : "Run Multi-Agent Refactor"}
          </button>
          {activeJobId && (
            <span style={{ fontSize: 13, color: "#94a3b8" }}>
              Job ID: <code style={{ color: "#e2e8f0" }}>{activeJobId}</code>
            </span>
          )}
        </div>
        {statusMsg && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 8,
              background: "#0f172a",
              border: "1px solid #1e293b",
              fontSize: 14,
              color: "#e2e8f0",
            }}
          >
            {statusMsg}
          </div>
        )}
      </section>

      <section style={cardStyle}>
        <h2 style={{ marginTop: 0, fontSize: 18, color: "#f1f5f9" }}>
          3. Dependency Graph{" "}
          <span style={{ fontSize: 14, fontWeight: 400, color: "#94a3b8" }}>
            ({nodes.length} nodes · {edges.length} edges)
          </span>
        </h2>
        {edges.length === 0 ? (
          <p style={{ color: "#64748b", margin: 0 }}>Upload a repository to inspect its AST graph.</p>
        ) : (
          <div
            style={{
              maxHeight: 240,
              overflowY: "auto",
              background: "#0f172a",
              border: "1px solid #1e293b",
              borderRadius: 8,
              padding: 12,
              fontSize: 13,
            }}
          >
            {edges.map((e, i) => (
              <div key={i} style={{ padding: "3px 0" }}>
                <code style={{ color: "#7dd3fc" }}>{nodeLabelMap.get(e.source) || e.source}</code>{" "}
                <span style={{ color: "#94a3b8" }}>--[{e.type}]--&gt;</span>{" "}
                <code style={{ color: "#c4b5fd" }}>{nodeLabelMap.get(e.target) || e.target}</code>
              </div>
            ))}
          </div>
        )}
      </section>

      {refactorRes && (
        <section style={cardStyle}>
          <h2 style={{ marginTop: 0, fontSize: 18, color: "#f1f5f9" }}>
            4. Verification &amp; Human Review
          </h2>

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14, fontSize: 14 }}>
            <span
              style={{
                padding: "4px 10px",
                borderRadius: 6,
                fontWeight: 700,
                background: refactorRes.test_passed ? "rgba(34,197,94,0.18)" : "rgba(239,68,68,0.18)",
                color: refactorRes.test_passed ? "#4ade80" : "#f87171",
              }}
            >
              Verification: {refactorRes.test_passed ? "PASSED" : "FAILED"}
            </span>
            <span style={{ padding: "4px 10px", borderRadius: 6, background: "#1e293b" }}>
              Retries: {refactorRes.retry_count}
            </span>
            <span style={{ padding: "4px 10px", borderRadius: 6, background: "#1e293b" }}>
              Status: {refactorRes.approval_status}
            </span>
          </div>

          <p style={{ fontSize: 14, color: "#cbd5e1" }}>
            <strong>Impacted Files:</strong> {refactorRes.impacted_files.join(", ") || "None"}
          </p>

          <div style={{ display: "flex", gap: 10, marginBottom: 20, flexWrap: "wrap" }}>
            <button onClick={() => handleDecision("approve")} style={{ ...btnPrimary, background: "#16a34a" }}>
              Approve Changes
            </button>
            <button onClick={() => handleDecision("reject")} style={btnSecondary}>
              Reject Changes
            </button>
            {refactorRes.approval_status === "approved" && sessionId && (
              <a
                href={`${API_BASE}/refactor/export?session_id=${encodeURIComponent(sessionId)}`}
                download={`refactored_${sessionId}.zip`}
              >
                <button type="button" style={btnPrimary}>
                  Download Refactored .ZIP
                </button>
              </a>
            )}
          </div>

          {complexityRows.length > 0 && (
            <>
              <h3 style={{ fontSize: 16, color: "#f1f5f9" }}>Cyclomatic Complexity (Radon)</h3>
              <div style={{ overflowX: "auto", marginBottom: 20 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: "#0f172a", textAlign: "left" }}>
                      <th style={{ padding: 10, border: "1px solid #1e293b" }}>File</th>
                      <th style={{ padding: 10, border: "1px solid #1e293b" }}>Function</th>
                      <th style={{ padding: 10, border: "1px solid #1e293b" }}>Before</th>
                      <th style={{ padding: 10, border: "1px solid #1e293b" }}>After</th>
                      <th style={{ padding: 10, border: "1px solid #1e293b" }}>Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {complexityRows.map((row, idx) => (
                      <tr key={`${row.file}-${row.name}-${idx}`}>
                        <td style={{ padding: 8, border: "1px solid #1e293b" }}>{row.file}</td>
                        <td style={{ padding: 8, border: "1px solid #1e293b" }}>
                          <code style={{ color: "#7dd3fc" }}>{row.name}</code>
                        </td>
                        <td style={{ padding: 8, border: "1px solid #1e293b" }}>{row.before}</td>
                        <td style={{ padding: 8, border: "1px solid #1e293b" }}>{row.after}</td>
                        <td style={{ padding: 8, border: "1px solid #1e293b" }}>{row.delta}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h3 style={{ fontSize: 16, color: "#f1f5f9" }}>Architect Plan</h3>
          <PlanViewer text={refactorRes.plan} />

          {refactorRes.error_log && (
            <>
              <h3 style={{ fontSize: 16, color: "#fca5a5" }}>Verification Log</h3>
              <pre
                style={{
                  background: "#2a1215",
                  border: "1px solid #7f1d1d",
                  borderRadius: 8,
                  padding: 14,
                  color: "#fecaca",
                  whiteSpace: "pre-wrap",
                  fontSize: 13,
                }}
              >
                {refactorRes.error_log}
              </pre>
            </>
          )}

          <h3 style={{ fontSize: 16, color: "#f1f5f9" }}>Unified Diffs</h3>
          {Object.entries(refactorRes.diffs).map(([file, diffText]) => (
            <div key={file} style={{ marginBottom: 16 }}>
              <strong style={{ color: "#e2e8f0", fontSize: 14 }}>{file}</strong>
              <DiffViewer diffText={diffText} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}