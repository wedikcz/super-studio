import { useState } from 'react';
import { Award, Play, CheckCircle2, XCircle, AlertCircle } from 'lucide-react';
import type { FrontierScorecard } from '../lib/frontierParity';

export function FrontierBenchmarkPanel() {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scorecard, setScorecard] = useState<FrontierScorecard | null>(null);

  const handleRunBenchmark = async () => {
    setRunning(true);
    setError(null);
    try {
      const resp = await fetch('/api/evals/benchmark', { method: 'POST' });
      const data = (await resp.json()) as {
        ok?: boolean;
        scorecard?: FrontierScorecard;
        error?: { message?: string } | string;
      };
      if (!resp.ok || !data.scorecard) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || `Benchmark failed (${resp.status}).`;
        setError(msg);
        return;
      }
      setScorecard(data.scorecard);
    } catch {
      setError('Network error running POST /api/evals/benchmark.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-[rgba(56,189,248,0.28)] bg-[#121721] p-4">
      <div className="flex flex-col justify-between gap-3 border-b border-[rgba(148,163,184,0.12)] pb-3 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-start gap-2 sm:items-center">
            <Award className="mt-1 h-4 w-4 shrink-0 text-[#38BDF8] sm:mt-0" />
            <h2 className="font-display text-lg font-semibold leading-snug text-[#F8FAFC]">
              Frontier Parity &amp; Live Readiness Benchmark (<span className="break-all font-mono text-[#7DD3FC]">/api/evals/benchmark</span>)
            </h2>
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Runs live verification across API contracts, dense embeddings, 2-hop OSINT GraphRAG, All-MCP tool gating, isolated Jest/Pytest execution, and SAST/SSRF guardrails.
          </p>
        </div>

        <button
          type="button"
          disabled={running}
          onClick={() => void handleRunBenchmark()}
          className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-60"
        >
          <Play className="h-3.5 w-3.5 shrink-0" />
          <span>{running ? 'Benchmarking…' : 'Run Live Parity Benchmark'}</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!scorecard ? (
        <div className="rounded border border-[rgba(148,163,184,0.14)] bg-[#0B0E14] px-3 py-3 text-xs text-[#94A3B8]">
          Click <span className="font-medium text-[#E2E8F0]">Run Live Parity Benchmark</span> to execute live end-to-end subsystem checks and inspect objective parity against OpenAI, Anthropic Claude, and Google Gemini.
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#16A34A]/35 bg-[#0B0E14] px-3 py-2 text-xs tabular-nums">
            <span className="font-mono text-[#86EFAC]">
              Subsystem Checks Passed: {scorecard.overallScorePct}% ({scorecard.checks.filter((c) => c.status === 'pass').length}/{scorecard.checks.length})
            </span>
            <span className="font-mono text-[#94A3B8]">
              Upstream Key: {scorecard.geminiConfigured ? 'configured (live)' : 'offline deterministic mode'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {scorecard.checks.map((chk) => (
              <div
                key={chk.id}
                className="flex flex-col gap-1 rounded border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="inline-flex items-start gap-1.5 font-semibold text-[#F8FAFC]">
                    {chk.status === 'pass' ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ADE80]" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FCA5A5]" />
                    )}
                    <span>{chk.pillar}</span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-[#94A3B8]">
                    {chk.durationMs} ms
                  </span>
                </div>
                <p className="text-[#CBD5E1]">{chk.detail}</p>
                <span className="font-mono text-[10px] text-[#7DD3FC]">{chk.rivalReference}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {scorecard.paritySummary.map((row) => (
              <div
                key={row.competitor}
                className="flex flex-col justify-between gap-2 rounded border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] p-3 text-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display font-semibold text-[#F8FAFC]">{row.competitor}</span>
                    <span className="font-mono tabular-nums text-[#7DD3FC]">{row.achievedPct}% parity</span>
                  </div>
                  <p className="mt-1.5 leading-relaxed text-[#86EFAC]">{row.strengths}</p>
                </div>
                <p className="border-t border-[rgba(148,163,184,0.1)] pt-2 leading-relaxed text-[#FDE68A]">
                  Gap: {row.honestGap}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
