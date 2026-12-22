import { useState, useMemo } from 'react';
import { GitBranch, AlertCircle, Sparkles } from 'lucide-react';
import {
  buildSampleTotResult,
  evaluateAndPruneTree,
  type TotResult,
} from '../lib/reasoning';

export function ReasoningLabPanel() {
  const [problem, setProblem] = useState(
    'Design a zero-trust failover plan between a 16 GB CPU VPS control plane and an optional 24 GB Tailscale GPU worker so chat stays live when the GPU sleeps.'
  );
  const [pruneThreshold, setPruneThreshold] = useState(0.6);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawResult, setRawResult] = useState<TotResult | null>(() =>
    buildSampleTotResult(
      'Zero-trust failover plan between a 16 GB CPU VPS and an optional 24 GB Tailscale GPU worker',
      0.6
    )
  );

  // Dynamically re-evaluate pruning whenever the threshold slider moves
  const evaluated = useMemo(() => {
    if (!rawResult) return null;
    const { nodes, winningNodeId, prunedNodes } = evaluateAndPruneTree(
      rawResult.nodes.map(({ id, parentId, depth, branchIndex, label, thoughtText, score }) => ({
        id,
        parentId,
        depth,
        branchIndex,
        label,
        thoughtText,
        score: {
          correctness: score.correctness,
          coherence: score.coherence,
          completeness: score.completeness,
          constraintAdherence: score.constraintAdherence,
          critique: score.critique,
        },
      })),
      pruneThreshold
    );
    const winner = nodes.find((n) => n.id === winningNodeId);
    return {
      ...rawResult,
      nodes,
      winningNodeId,
      prunedNodes,
      confidence: winner?.score.compositeScore ?? rawResult.confidence,
    };
  }, [rawResult, pruneThreshold]);

  const handleRunLiveTot = async () => {
    const trimmed = problem.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setError(null);

    try {
      const resp = await fetch('/api/reasoning/tot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ problem: trimmed, pruneThreshold }),
      });
      const data = (await resp.json()) as {
        finalAnswer?: string;
        nodes?: Array<{
          id: string;
          parentId: string;
          depth: number;
          branchIndex: number;
          label: string;
          thoughtText: string;
          correctness: number;
          coherence: number;
          completeness: number;
          constraintAdherence: number;
          critique: string;
        }>;
        error?: { message?: string } | string;
      };
      if (!resp.ok || data.error || !data.nodes) {
        const msg = typeof data.error === 'string' ? data.error : data.error?.message;
        setError(msg || `Request failed (${resp.status}).`);
        return;
      }

      const { nodes, winningNodeId, prunedNodes } = evaluateAndPruneTree(
        data.nodes.map((n) => ({
          id: n.id,
          parentId: n.depth === 0 ? null : n.parentId || null,
          depth: n.depth,
          branchIndex: n.branchIndex,
          label: n.label,
          thoughtText: n.thoughtText,
          score: {
            correctness: n.correctness,
            coherence: n.coherence,
            completeness: n.completeness,
            constraintAdherence: n.constraintAdherence,
            critique: n.critique,
          },
        })),
        pruneThreshold
      );
      const winner = nodes.find((n) => n.id === winningNodeId);

      setRawResult({
        problem: trimmed,
        winningNodeId,
        finalAnswer: data.finalAnswer || winner?.thoughtText || '',
        confidence: winner?.score.compositeScore ?? 0.85,
        totalNodes: nodes.length,
        prunedNodes,
        nodes,
        source: 'gemini',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/reasoning/tot.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadSample = () => {
    setError(null);
    setRawResult(buildSampleTotResult(problem.trim() || 'Hybrid VPS + GPU architecture', pruneThreshold));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <label htmlFor="tot-problem-input" className="text-xs font-medium text-[#CBD5E1]">
          Problem statement for Tree-of-Thoughts &amp; Best-of-N Critic loop
        </label>
        <textarea
          id="tot-problem-input"
          rows={2}
          value={problem}
          onChange={(e) => setProblem(e.target.value)}
          className="mt-2 w-full resize-none rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] p-3 text-sm text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
        />

        <div className="mt-3 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <label className="flex flex-1 items-center gap-3 text-xs text-[#94A3B8] sm:max-w-xs">
            <span className="whitespace-nowrap">Prune threshold</span>
            <input
              type="range"
              min={0.3}
              max={0.95}
              step={0.05}
              value={pruneThreshold}
              onChange={(e) => setPruneThreshold(Number(e.target.value))}
              className="flex-1 accent-[#38BDF8]"
            />
            <span className="font-mono tabular-nums text-[#F8FAFC]">{pruneThreshold.toFixed(2)}</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadSample}
              className="min-h-[38px] whitespace-nowrap rounded-md border border-[rgba(148,163,184,0.2)] px-3.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#181F2C]"
            >
              Run Sample Tree
            </button>
            <button
              type="button"
              disabled={loading || !problem.trim()}
              onClick={() => void handleRunLiveTot()}
              className="inline-flex min-h-[38px] items-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span>{loading ? 'Exploring…' : 'Run Live ToT'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {evaluated && (
        <>
          <div className="rounded-lg border border-[#38BDF8]/35 bg-[#0F141D] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#7DD3FC]">
                <Sparkles className="h-3.5 w-3.5" />
                Winning synthesis ({evaluated.source === 'gemini' ? 'gemini-helium' : 'offline sample'})
              </span>
              <span className="font-mono tabular-nums">
                Score {evaluated.confidence.toFixed(2)} · {evaluated.totalNodes} nodes · {evaluated.prunedNodes} pruned
              </span>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-[#E2E8F0]">{evaluated.finalAnswer}</p>
          </div>

          <div className="flex flex-col gap-3">
            {evaluated.nodes.map((node) => {
              const isWinner = node.id === evaluated.winningNodeId;
              return (
                <article
                  key={node.id}
                  style={{ marginLeft: `${Math.min(node.depth, 2) * 20}px` }}
                  className={`rounded-lg border p-4 ${
                    isWinner
                      ? 'border-[#16A34A]/60 bg-[#16A34A]/8'
                      : node.pruned
                      ? 'border-[#DC2626]/35 bg-[#121721]/60 opacity-75'
                      : 'border-[rgba(148,163,184,0.14)] bg-[#121721]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[#F8FAFC]">{node.label}</span>
                      <span aria-hidden="true" className="text-[#64748B]">·</span>
                      <span className="font-mono text-[#94A3B8]">depth {node.depth}</span>
                      {isWinner && (
                        <>
                          <span aria-hidden="true" className="text-[#64748B]">·</span>
                          <span className="font-medium text-[#4ADE80]">Winner</span>
                        </>
                      )}
                      {node.pruned && (
                        <>
                          <span aria-hidden="true" className="text-[#64748B]">·</span>
                          <span className="font-medium text-[#F87171]">Pruned</span>
                        </>
                      )}
                    </div>
                    <span className="font-mono text-xs tabular-nums text-[#E2E8F0]">
                      Composite {node.score.compositeScore.toFixed(2)}
                    </span>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">{node.thoughtText}</p>
                  <p className="mt-1.5 text-[11px] text-[#94A3B8]">Critic: {node.score.critique}</p>

                  <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-[#64748B]">
                    <span>Correct {node.score.correctness.toFixed(2)}</span>
                    <span>Coherence {node.score.coherence.toFixed(2)}</span>
                    <span>Complete {node.score.completeness.toFixed(2)}</span>
                    <span>Constraints {node.score.constraintAdherence.toFixed(2)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
