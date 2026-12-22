import { useState, useMemo, useEffect } from 'react';
import {
  Play,
  RotateCcw,
  OctagonX,
  Check,
  Ban,
  Download,
  Sparkles,
  AlertCircle,
  ShieldAlert,
} from 'lucide-react';
import {
  applyPoliciesToMission,
  approveDagNode,
  blockDagNode,
  buildSampleSuperAgentMission,
  computeDagWaves,
  killMission,
  stepMissionWave,
  summarizeEvidence,
  type DagNodeStatus,
  type SuperAgentMission,
} from '../lib/superAgentDag';
import { sha256Hex } from '../lib/diffPatcher';

const STATUS_COLOR: Record<DagNodeStatus, string> = {
  completed: '#4ADE80',
  running: '#38BDF8',
  pending: '#94A3B8',
  awaiting_approval: '#F59E0B',
  blocked: '#F87171',
  killed: '#EF4444',
};

export function MultiAgentPanel({ initialObjective }: { initialObjective?: string }) {
  const [mission, setMission] = useState<SuperAgentMission>(() => buildSampleSuperAgentMission(initialObjective));
  const [objectiveInput, setObjectiveInput] = useState(
    initialObjective ||
      'Harden hybrid VPS + Tailscale GPU stack, inspect official docs via policy-gated LAM, and pass defensive release gates.'
  );
  useEffect(() => {
    if (initialObjective && initialObjective.trim()) {
      setObjectiveInput(initialObjective);
      setMission(buildSampleSuperAgentMission(initialObjective));
      setExecutionLog([]);
    }
  }, [initialObjective]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('n-lam-submit');
  const [planning, setPlanning] = useState(false);
  const [executingWave, setExecutingWave] = useState(false);
  const [executionLog, setExecutionLog] = useState<
    Array<{
      nodeId: string;
      role: string;
      toolUsed: string;
      status: 'completed' | 'blocked';
      durationMs: number;
      summary: string;
    }>
  >([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dag = useMemo(() => computeDagWaves(mission.nodes), [mission.nodes]);
  const evidenceCounts = useMemo(() => summarizeEvidence(mission.evidence), [mission.evidence]);
  const selectedNode = useMemo(
    () => mission.nodes.find((n) => n.id === selectedNodeId) ?? mission.nodes[0],
    [mission.nodes, selectedNodeId]
  );

  // Compute clean wave-based SVG layout coordinates
  const layout = useMemo(() => {
    const positions = new Map<string, { x: number; y: number }>();
    const waveCount = Math.max(1, dag.waves.length);
    const width = 960;
    const height = 310;
    const padX = 82;
    const padY = 48;
    const usableW = Math.max(200, width - padX * 2);
    const usableH = Math.max(140, height - padY * 2);

    dag.waves.forEach((wave, wIdx) => {
      const x = waveCount === 1 ? width / 2 : padX + (wIdx / (waveCount - 1)) * usableW;
      const nCount = wave.length;
      wave.forEach((nodeId, nIdx) => {
        const y = nCount === 1 ? height / 2 : padY + (nIdx / (nCount - 1)) * usableH;
        positions.set(nodeId, { x, y });
      });
    });

    return { width, height, positions };
  }, [dag.waves]);

  const completedCount = mission.nodes.filter((n) => n.status === 'completed').length;
  const awaitingCount = mission.nodes.filter((n) => n.status === 'awaiting_approval').length;
  const blockedCount = mission.nodes.filter((n) => n.status === 'blocked').length;

  const handlePlanAi = async () => {
    const goal = objectiveInput.trim();
    if (!goal || planning) return;
    setPlanning(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/agents/dag/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ objective: goal, networkScope: mission.networkScope }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        aiGenerated?: boolean;
        aiNotice?: string;
        mission?: SuperAgentMission;
        error?: string;
      };
      if (!resp.ok || data.ok === false || !data.mission) {
        setError(data.error || `DAG planning failed (${resp.status}).`);
        return;
      }
      setMission(data.mission);
      setSelectedNodeId(data.mission.nodes[0]?.id ?? '');
      setNotice(
        data.aiGenerated
          ? `Planned ${data.mission.nodes.length}-node acyclic DAG with gemini-helium & Zero-Trust LAM policies.`
          : data.aiNotice || 'Loaded verified deterministic fallback DAG.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/agents/dag/plan.');
    } finally {
      setPlanning(false);
    }
  };

  const handleToggleNetworkScope = (scope: 'offline' | 'allowlist') => {
    setMission((prev) => applyPoliciesToMission({ ...prev, networkScope: scope }));
  };

  const handleExecuteWaveLive = async () => {
    if (executingWave) return;
    setExecutingWave(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/agents/dag/execute-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        executedCount?: number;
        executions?: Array<{
          nodeId: string;
          role: string;
          toolUsed: string;
          status: 'completed' | 'blocked';
          durationMs: number;
          summary: string;
        }>;
        mission?: SuperAgentMission;
        error?: { message?: string } | string;
      };
      if (!resp.ok || !data.mission) {
        const errMsg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || `Live wave execution failed (${resp.status}).`;
        setError(errMsg);
        return;
      }
      setMission(data.mission);
      if (Array.isArray(data.executions) && data.executions.length > 0) {
        setExecutionLog((prev) => [...data.executions!, ...prev].slice(0, 20));
        setNotice(
          `Executed ${data.executedCount} ready node(s) on live server workers (${data.executions
            .map((e) => e.toolUsed)
            .join(', ')}).`
        );
      } else {
        setNotice('No ready pending nodes available — approve any gated T2/T3 nodes or reset sample.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/agents/dag/execute-wave.');
    } finally {
      setExecutingWave(false);
    }
  };

  const handleExportAuditReport = async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      mission,
      validation: dag,
      evidenceSummary: evidenceCounts,
    };
    const body = JSON.stringify(payload, null, 2);
    const sha256 = await sha256Hex(body);
    const signedBundle = JSON.stringify({ manifest: { algorithm: 'SHA-256', sha256 }, ...payload }, null, 2);
    const blob = new Blob([signedBundle], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mission.missionId}-audit.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Mission Planner & Controls */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={objectiveInput}
            onChange={(e) => setObjectiveInput(e.target.value)}
            aria-label="Multi-agent mission objective"
            placeholder="Describe a defensive engineering & LAM mission…"
            className="min-h-[40px] flex-1 rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
          <button
            type="button"
            disabled={planning || !objectiveInput.trim()}
            onClick={() => void handlePlanAi()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{planning ? 'Planning DAG…' : 'Plan with AI (DAG)'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={executingWave}
              onClick={() => void handleExecuteWaveLive()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded bg-[#16A34A] px-3 text-xs font-semibold text-[#F8FAFC] hover:bg-[#15803D] disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{executingWave ? 'Executing Wave…' : 'Execute Wave (Live Server)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMission((prev) => stepMissionWave(prev))}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs font-medium text-[#CBD5E1] hover:border-[#38BDF8]/60"
            >
              <span>Step Local</span>
            </button>
            <button
              type="button"
              onClick={() => setMission((prev) => killMission(prev))}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[#DC2626]/50 bg-[#DC2626]/12 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#DC2626]/20"
            >
              <OctagonX className="h-3.5 w-3.5" />
              <span>Kill Switch</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const sample = buildSampleSuperAgentMission(objectiveInput);
                setMission(sample);
                setSelectedNodeId('n-lam-submit');
                setExecutionLog([]);
                setNotice(null);
                setError(null);
              }}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs font-medium text-[#CBD5E1] hover:bg-[#181F2C]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Sample</span>
            </button>
            <div className="flex items-center gap-1 rounded bg-[#0B0E14] p-0.5" role="group" aria-label="Network scope">
              {(['allowlist', 'offline'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => handleToggleNetworkScope(scope)}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                    mission.networkScope === scope ? 'bg-[#181F2C] text-[#7DD3FC]' : 'text-[#94A3B8]'
                  }`}
                >
                  {scope}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-[#94A3B8]">
            <span>{dag.waves.length} waves · {completedCount}/{mission.nodes.length} done</span>
            <span>·</span>
            <span>{awaitingCount} gated · {blockedCount} blocked</span>
            <button
              type="button"
              onClick={() => void handleExportAuditReport()}
              className="inline-flex items-center gap-1 text-[#7DD3FC] hover:underline"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Audit (.json)</span>
            </button>
          </div>
        </div>

        {notice && <div className="text-xs text-[#7DD3FC]">{notice}</div>}
        {error && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Wave DAG SVG + Selected Node Inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="flex flex-col rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:col-span-8">
          <div className="mb-2 flex items-center justify-between text-xs">
            <h3 className="font-semibold text-[#F8FAFC]">Deterministic Task DAG (Live Execution Orchestrator)</h3>
            <span className="font-mono text-[#64748B]">{dag.valid ? 'acyclic · valid' : 'invalid graph'}</span>
          </div>
          <div className="overflow-x-auto rounded bg-[#0B0E14]">
            <svg
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className="h-[310px] w-full min-w-[600px]"
              role="img"
              aria-label="Multi-superagent execution wave DAG"
            >
              {mission.nodes.map((node) =>
                node.dependsOn.map((depId) => {
                  const a = layout.positions.get(depId);
                  const b = layout.positions.get(node.id);
                  if (!a || !b) return null;
                  const active = selectedNode?.id === node.id || selectedNode?.id === depId;
                  return (
                    <line
                      key={`${depId}->${node.id}`}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={active ? 'rgba(56,189,248,0.75)' : 'rgba(148,163,184,0.22)'}
                      strokeWidth={active ? 2 : 1.2}
                    />
                  );
                })
              )}
              {mission.nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const isSelected = selectedNode?.id === node.id;
                const color = STATUS_COLOR[node.status];
                const shortTitle = node.title.length > 18 ? `${node.title.slice(0, 17)}…` : node.title;
                return (
                  <g
                    key={node.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.title} (${node.role}, ${node.status})`}
                    aria-pressed={isSelected}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    className="cursor-pointer focus:outline-none"
                    onClick={() => setSelectedNodeId(node.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedNodeId(node.id);
                      }
                    }}
                  >
                    <rect
                      x={-60}
                      y={-22}
                      width={120}
                      height={44}
                      rx={6}
                      fill="#121721"
                      stroke={isSelected ? '#38BDF8' : color}
                      strokeWidth={isSelected ? 2 : 1.2}
                    />
                    <text y={-5} textAnchor="middle" fill="#F8FAFC" fontSize="9.5" fontFamily="DM Sans, sans-serif">
                      {shortTitle}
                    </text>
                    <text y={10} textAnchor="middle" fill={color} fontSize="8.5" fontFamily="JetBrains Mono, monospace">
                      {node.role} · {node.policyTier}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#94A3B8]">
            <span>completed: green</span>
            <span>pending: slate</span>
            <span>awaiting_approval: amber</span>
            <span>blocked/killed: red</span>
          </div>
        </section>

        {/* Selected Node Inspector & HITL Gate Controls */}
        <section className="flex flex-col justify-between gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:col-span-4">
          {selectedNode ? (
            <div className="flex flex-col gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#94A3B8]">
                  <span style={{ color: STATUS_COLOR[selectedNode.status] }}>{selectedNode.status}</span>
                  <span>·</span>
                  <span>{selectedNode.role}</span>
                  <span>·</span>
                  <span>{selectedNode.policyTier}</span>
                </div>
                <h4 className="mt-1 text-sm font-semibold text-[#F8FAFC]">{selectedNode.title}</h4>
                <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">{selectedNode.description}</p>
              </div>

              <div className="rounded bg-[#0B0E14] p-2.5 text-[11px]">
                <div className="text-[#64748B]">Model / Worker</div>
                <div className="mt-0.5 font-mono text-[#7DD3FC]">{selectedNode.modelAlias}</div>
              </div>

              {selectedNode.lamAction && (
                <div className="rounded border border-[rgba(148,163,184,0.14)] bg-[#0B0E14] p-2.5 text-[11px]">
                  <div className="flex items-center gap-1.5 font-medium text-[#F8FAFC]">
                    <ShieldAlert className="h-3.5 w-3.5 text-[#F59E0B]" />
                    <span>LAM Action ({selectedNode.lamAction.actionType})</span>
                  </div>
                  {selectedNode.lamAction.targetUrl && (
                    <div className="mt-1 break-all font-mono text-[#94A3B8]">{selectedNode.lamAction.targetUrl}</div>
                  )}
                  {selectedNode.lamPolicy?.blockedReason && (
                    <div className="mt-1.5 text-[#FCA5A5]">{selectedNode.lamPolicy.blockedReason}</div>
                  )}
                </div>
              )}

              {selectedNode.outputSummary && (
                <div className="text-xs leading-relaxed text-[#94A3B8]">{selectedNode.outputSummary}</div>
              )}
            </div>
          ) : (
            <div className="text-xs text-[#94A3B8]">Select a DAG node to inspect policy tier and dependencies.</div>
          )}

          {selectedNode && (selectedNode.status === 'awaiting_approval' || selectedNode.status === 'pending') && (
            <div className="flex flex-wrap gap-2 border-t border-[rgba(148,163,184,0.12)] pt-3">
              {selectedNode.status === 'awaiting_approval' && (
                <button
                  type="button"
                  onClick={() => setMission((prev) => approveDagNode(prev, selectedNode.id))}
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded bg-[#16A34A] px-3 text-xs font-semibold text-[#F8FAFC] hover:bg-[#15803D]"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Approve Gate</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setMission((prev) => blockDagNode(prev, selectedNode.id))}
                className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] px-3 text-xs text-[#FCA5A5] hover:bg-[#DC2626]/10"
              >
                <Ban className="h-3.5 w-3.5" />
                <span>Block</span>
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Evidence Ledger */}
      <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5 text-xs">
          <span className="font-semibold text-[#F8FAFC]">Evidence Ledger</span>
          <span className="font-mono tabular-nums text-[#94A3B8]">
            supported {evidenceCounts.supported} · unverified {evidenceCounts.unverified} · contradicted {evidenceCounts.contradicted}
          </span>
        </div>
        <table className="w-full min-w-[580px] text-left text-xs">
          <tbody>
            {mission.evidence.map((ev) => (
              <tr key={ev.id} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                <td className="px-4 py-2.5 font-mono text-[#64748B]">{ev.nodeId}</td>
                <td className="px-4 py-2.5 text-[#CBD5E1]">{ev.claim}</td>
                <td
                  className={`px-4 py-2.5 font-mono ${
                    ev.status === 'supported'
                      ? 'text-[#4ADE80]'
                      : ev.status === 'contradicted'
                      ? 'text-[#F87171]'
                      : 'text-[#FCD34D]'
                  }`}
                >
                  {ev.status}
                </td>
                <td className="px-4 py-2.5 text-right font-mono text-[#64748B]">{ev.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Live Wave Server Execution Trace */}
      {executionLog.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
          <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5 text-xs">
            <span className="font-semibold text-[#F8FAFC]">Live Worker Execution Trace</span>
            <span className="font-mono tabular-nums text-[#7DD3FC]">{executionLog.length} node runs</span>
          </div>
          <div className="divide-y divide-[rgba(148,163,184,0.08)]">
            {executionLog.map((entry, idx) => (
              <div
                key={`${entry.nodeId}-${idx}`}
                className="flex flex-col gap-1 px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <span className={entry.status === 'completed' ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
                    [{entry.status}]
                  </span>
                  <span className="text-[#F8FAFC]">{entry.nodeId}</span>
                  <span className="text-[#64748B]">·</span>
                  <span className="text-[#7DD3FC]">{entry.toolUsed}</span>
                  <span className="text-[#64748B]">·</span>
                  <span className="tabular-nums text-[#94A3B8]">{entry.durationMs} ms</span>
                </div>
                <span className="text-[#CBD5E1]">{entry.summary}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
