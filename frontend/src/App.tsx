import { useEffect, useMemo, useRef, useState } from "react";

const API_BASE = (import.meta.env.VITE_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const GITHUB_REPO_URL = "https://github.com/YASWANTH1976/graph-rag-refactor";
const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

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

function getNodeLabel(node: GraphNode): string {
  return (
    (node.props?.name as string) ||
    (node.props?.path as string) ||
    node.labels?.[0] ||
    node.id
  );
}

function getNodeCategory(node: GraphNode): "File" | "Function" | "Module" {
  const first = node.labels?.[0] || "";
  if (first === "File") return "File";
  if (first === "Function") return "Function";
  return "Module";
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

function DependencyGraphView({
  nodes,
  edges,
  nodeLabelMap,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  nodeLabelMap: Map<string, string>;
}) {
  const [viewMode, setViewMode] = useState<"visual" | "list">("visual");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const activeId = hoveredId || selectedId;

  const layout = useMemo(() => {
    const columns: Record<"File" | "Function" | "Module", GraphNode[]> = {
      File: [],
      Function: [],
      Module: [],
    };

    nodes.forEach((n) => {
      columns[getNodeCategory(n)].push(n);
    });

    (Object.keys(columns) as Array<"File" | "Function" | "Module">).forEach((k) => {
      columns[k].sort((a, b) => getNodeLabel(a).localeCompare(getNodeLabel(b)));
    });

    const colX: Record<"File" | "Function" | "Module", number> = {
      File: 140,
      Function: 460,
      Module: 780,
    };

    const rowGap = 54;
    const topPad = 56;
    const maxCount = Math.max(
      columns.File.length,
      columns.Function.length,
      columns.Module.length,
      1
    );
    const height = Math.max(260, topPad + maxCount * rowGap + 24);

    const positions = new Map<string, { x: number; y: number; category: "File" | "Function" | "Module" }>();
    (Object.keys(columns) as Array<"File" | "Function" | "Module">).forEach((cat) => {
      const list = columns[cat];
      const totalColHeight = list.length * rowGap;
      const startY = topPad + Math.max(0, (maxCount * rowGap - totalColHeight) / 2);
      list.forEach((n, idx) => {
        positions.set(n.id, {
          x: colX[cat],
          y: startY + idx * rowGap,
          category: cat,
        });
      });
    });

    return { positions, height, colX };
  }, [nodes]);

  const connectedNodeIds = useMemo(() => {
    if (!activeId) return null;
    const set = new Set<string>([activeId]);
    edges.forEach((e) => {
      if (e.source === activeId) set.add(e.target);
      if (e.target === activeId) set.add(e.source);
    });
    return set;
  }, [activeId, edges]);

  const activeSummary = useMemo(() => {
    if (!activeId) return null;
    const incoming = edges.filter((e) => e.target === activeId).length;
    const outgoing = edges.filter((e) => e.source === activeId).length;
    return {
      label: nodeLabelMap.get(activeId) || activeId,
      incoming,
      outgoing,
    };
  }, [activeId, edges, nodeLabelMap]);

  if (nodes.length === 0) {
    return (
      <p style={{ color: "#64748b", margin: 0 }}>
        Upload a repository or click <strong>Try 1-Click Sample Repo</strong> above to inspect its AST graph.
      </p>
    );
  }

  const categoryColors: Record<"File" | "Function" | "Module", { fill: string; stroke: string; text: string }> = {
    File: { fill: "rgba(56, 189, 248, 0.14)", stroke: "#38bdf8", text: "#bae6fd" },
    Function: { fill: "rgba(167, 139, 250, 0.16)", stroke: "#a78bfa", text: "#ede9fe" },
    Module: { fill: "rgba(52, 211, 153, 0.14)", stroke: "#34d399", text: "#d1fae5" },
  };

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <div style={{ display: "flex", gap: 14, fontSize: 12, color: "#cbd5e1", flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: 999, background: "#38bdf8", display: "inline-block" }} />
            File
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: 999, background: "#a78bfa", display: "inline-block" }} />
            Function
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: 999, background: "#34d399", display: "inline-block" }} />
            Module
          </span>
          <span style={{ color: "#64748b" }}>· Click or hover a node to trace callers</span>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            onClick={() => setViewMode("visual")}
            style={{
              background: viewMode === "visual" ? "#2563eb" : "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: 6,
              padding: "5px 10px",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Visual Graph
          </button>
          <button
            type="button"
            onClick={() => setViewMode("list")}
            style={{
              background: viewMode === "list" ? "#2563eb" : "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: 6,
              padding: "5px 10px",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Edge List
          </button>
        </div>
      </div>

      {viewMode === "visual" ? (
        <>
          <div
            style={{
              maxHeight: 420,
              overflow: "auto",
              background: "#020617",
              border: "1px solid #1e293b",
              borderRadius: 10,
            }}
          >
            <svg
              width={920}
              height={layout.height}
              viewBox={`0 0 920 ${layout.height}`}
              style={{ display: "block", minWidth: 920 }}
              onClick={() => setSelectedId(null)}
            >
              <defs>
                <marker
                  id="arrow-default"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
                </marker>
                <marker
                  id="arrow-active"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
                </marker>
              </defs>

              <text x={layout.colX.File} y={26} textAnchor="middle" fill="#64748b" fontSize={12} fontWeight={700}>
                FILES
              </text>
              <text x={layout.colX.Function} y={26} textAnchor="middle" fill="#64748b" fontSize={12} fontWeight={700}>
                FUNCTIONS
              </text>
              <text x={layout.colX.Module} y={26} textAnchor="middle" fill="#64748b" fontSize={12} fontWeight={700}>
                MODULES
              </text>

              {edges.map((e, idx) => {
                const src = layout.positions.get(e.source);
                const tgt = layout.positions.get(e.target);
                if (!src || !tgt) return null;

                const isHighlighted =
                  activeId !== null && (e.source === activeId || e.target === activeId);
                const isDimmed = activeId !== null && !isHighlighted;

                let pathD = "";
                if (src.x === tgt.x) {
                  const curveOffset = src.x > 400 ? 90 : -90;
                  const xEdge = src.x + (curveOffset > 0 ? 84 : -84);
                  pathD = `M ${xEdge} ${src.y} C ${xEdge + curveOffset} ${src.y}, ${xEdge + curveOffset} ${tgt.y}, ${xEdge} ${tgt.y}`;
                } else {
                  const dir = tgt.x > src.x ? 1 : -1;
                  const startX = src.x + dir * 84;
                  const endX = tgt.x - dir * 84;
                  const midX = (startX + endX) / 2;
                  pathD = `M ${startX} ${src.y} C ${midX} ${src.y}, ${midX} ${tgt.y}, ${endX} ${tgt.y}`;
                }

                return (
                  <path
                    key={`${e.source}-${e.target}-${e.type}-${idx}`}
                    d={pathD}
                    fill="none"
                    stroke={isHighlighted ? "#38bdf8" : "#334155"}
                    strokeWidth={isHighlighted ? 2.2 : 1.3}
                    strokeDasharray={e.type === "CALLS" ? "5 3" : undefined}
                    opacity={isDimmed ? 0.14 : isHighlighted ? 1 : 0.75}
                    markerEnd={isHighlighted ? "url(#arrow-active)" : "url(#arrow-default)"}
                  />
                );
              })}

              {nodes.map((n) => {
                const pos = layout.positions.get(n.id);
                if (!pos) return null;
                const colors = categoryColors[pos.category];
                const rawLabel = getNodeLabel(n);
                const shortLabel = rawLabel.length > 20 ? `${rawLabel.slice(0, 18)}…` : rawLabel;
                const isSelected = selectedId === n.id;
                const isDimmed = connectedNodeIds !== null && !connectedNodeIds.has(n.id);

                return (
                  <g
                    key={n.id}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    style={{ cursor: "pointer", opacity: isDimmed ? 0.22 : 1 }}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedId((prev) => (prev === n.id ? null : n.id));
                    }}
                  >
                    <title>{`${pos.category}: ${rawLabel}`}</title>
                    <rect
                      x={-84}
                      y={-17}
                      width={168}
                      height={34}
                      rx={8}
                      fill={colors.fill}
                      stroke={isSelected ? "#f8fafc" : colors.stroke}
                      strokeWidth={isSelected ? 2.2 : 1.4}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fill={colors.text}
                      fontSize={12}
                      fontFamily="monospace"
                    >
                      {shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          <div style={{ marginTop: 8, fontSize: 12, color: "#94a3b8", minHeight: 18 }}>
            {activeSummary ? (
              <span>
                Inspecting <code style={{ color: "#7dd3fc" }}>{activeSummary.label}</code> ·{" "}
                {activeSummary.incoming} incoming · {activeSummary.outgoing} outgoing
                {selectedId ? " (click background to reset)" : ""}
              </span>
            ) : (
              <span>Solid lines = DEFINES / IMPORTS · Dashed lines = CALLS</span>
            )}
          </div>
        </>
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
    </div>
  );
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

  async function handleLoadSample() {
    stopPolling();
    setLoading(true);
    setRefactorRes(null);
    setActiveJobId(null);
    setStatusMsg("Loading built-in sample Python repo into Neo4j (first wake on free tier takes ~30s)...");
    try {
      const res = await fetch(`${API_BASE}/repo/load-sample`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`Sample load failed: ${data.detail || "Unknown error"}`);
        return;
      }
      setSessionId(data.session_id);
      setUploadInfo(
        `Sample Demo (${data.session_id}) · ${data.files_count} files · ${data.functions_count} functions indexed`
      );
      setFunctionsList(data.functions || []);
      const preferred = (data.functions || []).find(
        (f: { name: string }) => f.name === "apply_discount"
      );
      setTargetFn(preferred ? preferred.name : data.functions?.[0]?.name || "auto");
      setGoal(
        "Reduce cyclomatic complexity of apply_discount using cleaner lookup logic while keeping all checkout tests passing."
      );
      await refreshGraph(data.session_id);
      setStatusMsg("Sample repo loaded. Inspect the dependency graph below or run the refactor.");
    } catch (err) {
      setStatusMsg(`Network error loading sample: ${String(err)}`);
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
      setStatusMsg("Upload a repository or load the sample demo first.");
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

  const nodeLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    nodes.forEach((n) => {
      map.set(n.id, getNodeLabel(n));
    });
    return map;
  }, [nodes]);

  const complexityRows = refactorRes
    ? buildComplexityRows(refactorRes.complexity_before, refactorRes.complexity_after)
    : [];

  return (
    <div style={{ maxWidth: 1120, margin: "0 auto", padding: "32px 20px 64px" }}>
      <header
        style={{
          marginBottom: 28,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 16,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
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
            <span style={{ fontSize: 12, color: "#64748b" }}>
              No login required · Temporary workspaces only
            </span>
          </div>
          <h1 style={{ margin: 0, fontSize: 28, color: "#f8fafc" }}>
            Automated Software Refactoring Studio
          </h1>
          <p style={{ color: "#94a3b8", marginTop: 8, marginBottom: 0 }}>
            Ingest a Python repository into Neo4j, scope changes by AST dependencies, verify with Pytest &amp; Radon, and approve diffs before export.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            style={{
              ...btnSecondary,
              textDecoration: "none",
              fontSize: 13,
              padding: "8px 14px",
            }}
          >
            GitHub
          </a>
          <a
            href={GITHUB_ISSUES_URL}
            target="_blank"
            rel="noreferrer"
            style={{
              ...btnSecondary,
              textDecoration: "none",
              fontSize: 13,
              padding: "8px 14px",
              borderColor: "#38bdf8",
              color: "#7dd3fc",
            }}
          >
            Report Bug / Request Feature
          </a>
        </div>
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
          <span style={{ color: "#64748b", fontSize: 13 }}>or</span>
          <button
            onClick={handleLoadSample}
            disabled={loading}
            style={{
              ...btnSecondary,
              borderColor: "#22c55e",
              color: "#86efac",
              opacity: loading ? 0.5 : 1,
            }}
          >
            Try 1-Click Sample Repo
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
        <DependencyGraphView nodes={nodes} edges={edges} nodeLabelMap={nodeLabelMap} />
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