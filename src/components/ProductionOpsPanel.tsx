import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw, ZapOff, RotateCcw, CheckCircle2, XCircle, FileCheck2, Copy, Check } from 'lucide-react';
import {
  SAMPLE_CONTRACT_PAYLOADS,
  type ContractName,
  type ContractValidationIssue,
  type ServerClusterBreaker,
} from '../lib/reflexionEngine';

const CONTRACT_OPTIONS: ContractName[] = [
  'HardwareProbeInput',
  'SandboxRunRequest',
  'DefensiveAuditRequest',
  'KnowledgeTriageRequest',
  'DagPlanRequest',
];

export function ProductionOpsPanel() {
  const [breakers, setBreakers] = useState<ServerClusterBreaker[]>([]);
  const [breakersErr, setBreakersErr] = useState<string | null>(null);
  const [loadingBreakers, setLoadingBreakers] = useState(false);

  const [metricsText, setMetricsText] = useState<string>('');
  const [copiedMetrics, setCopiedMetrics] = useState(false);
  const [showMetrics, setShowMetrics] = useState(false);

  const [contract, setContract] = useState<ContractName>('SandboxRunRequest');
  const [payloadText, setPayloadText] = useState<string>(() =>
    JSON.stringify(SAMPLE_CONTRACT_PAYLOADS.SandboxRunRequest, null, 2)
  );
  const [valResult, setValResult] = useState<{
    ok: boolean;
    message: string;
    issues: ContractValidationIssue[];
  } | null>(null);
  const [validating, setValidating] = useState(false);

  const loadBreakers = useCallback(async () => {
    setLoadingBreakers(true);
    setBreakersErr(null);
    try {
      const resp = await fetch('/api/cluster/breakers');
      const data = (await resp.json()) as { ok?: boolean; breakers?: ServerClusterBreaker[]; error?: string };
      if (!resp.ok || !data.breakers) {
        setBreakersErr(data.error || `Failed to load breakers (${resp.status}).`);
        return;
      }
      setBreakers(data.breakers);
    } catch (err: unknown) {
      setBreakersErr(err instanceof Error ? err.message : 'Unable to reach /api/cluster/breakers.');
    } finally {
      setLoadingBreakers(false);
    }
  }, []);

  const loadMetrics = useCallback(async () => {
    try {
      const resp = await fetch('/api/metrics');
      if (resp.ok) {
        setMetricsText(await resp.text());
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadBreakers();
    void loadMetrics();
  }, [loadBreakers, loadMetrics]);

  const triggerBreakerAction = async (id: string, action: 'fail' | 'probe' | 'recover') => {
    setBreakersErr(null);
    try {
      const resp = await fetch('/api/cluster/breakers/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const data = (await resp.json()) as { ok?: boolean; breakers?: ServerClusterBreaker[]; error?: string };
      if (!resp.ok || !data.breakers) {
        setBreakersErr(data.error || `Breaker action failed (${resp.status}).`);
        return;
      }
      setBreakers(data.breakers);
      if (showMetrics) void loadMetrics();
    } catch (err: unknown) {
      setBreakersErr(err instanceof Error ? err.message : 'Network error calling /api/cluster/breakers/action.');
    }
  };

  const handleSelectContract = (next: ContractName) => {
    setContract(next);
    setPayloadText(JSON.stringify(SAMPLE_CONTRACT_PAYLOADS[next], null, 2));
    setValResult(null);
  };

  const handleValidateContract = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      setValResult({
        ok: false,
        message: 'Invalid JSON syntax in payload editor.',
        issues: [{ field: '$json', message: 'Check commas, quotes, and braces.' }],
      });
      return;
    }

    setValidating(true);
    try {
      const resp = await fetch('/api/contracts/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract, payload: parsed }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        issues?: ContractValidationIssue[];
        error?: string;
      };
      if (resp.ok && data.ok) {
        setValResult({
          ok: true,
          message: `Contract ${contract} verified cleanly (HTTP ${resp.status}).`,
          issues: [],
        });
      } else {
        setValResult({
          ok: false,
          message: data.error || `Validation rejected (HTTP ${resp.status}).`,
          issues: Array.isArray(data.issues) ? data.issues : [],
        });
      }
    } catch (err: unknown) {
      setValResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Network error calling /api/contracts/validate.',
        issues: [],
      });
    } finally {
      setValidating(false);
    }
  };

  const handleCopyMetrics = async () => {
    try {
      await navigator.clipboard.writeText(metricsText);
      setCopiedMetrics(true);
      setTimeout(() => setCopiedMetrics(false), 1600);
    } catch {
      // ignore
    }
  };

  const stateColor = (state: ServerClusterBreaker['state']) =>
    state === 'closed' ? 'text-[#4ADE80]' : state === 'half_open' ? 'text-[#FCD34D]' : 'text-[#F87171]';

  return (
    <div className="flex flex-col gap-6">
      {/* Live Server Subsystem Probes & Circuit Breakers */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">
              Live Server Subsystem Breakers &amp; Probes
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Server-authoritative health checks backed by <code className="text-[#CBD5E1]">/api/cluster/breakers</code> and Prometheus <code className="text-[#CBD5E1]">/api/metrics</code>.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = !showMetrics;
                setShowMetrics(next);
                if (next) void loadMetrics();
              }}
              className="rounded border border-[rgba(148,163,184,0.2)] bg-[#121721] px-3 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50"
            >
              {showMetrics ? 'Hide /api/metrics' : 'Inspect /api/metrics'}
            </button>
            <button
              type="button"
              onClick={() => {
                void loadBreakers();
                void loadMetrics();
              }}
              className="inline-flex items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#121721] px-3 py-1.5 text-xs text-[#E2E8F0] hover:border-[#38BDF8]/50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingBreakers ? 'animate-spin' : ''}`} />
              Refresh Probes
            </button>
          </div>
        </div>

        {breakersErr && (
          <div className="rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {breakersErr}
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
                <th className="px-4 py-2.5 font-medium">Subsystem</th>
                <th className="px-4 py-2.5 font-medium">State</th>
                <th className="px-4 py-2.5 font-medium">Probe Detail</th>
                <th className="px-4 py-2.5 text-right font-medium">Faults</th>
                <th className="px-4 py-2.5 text-right font-medium">Latency</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {breakers.map((b) => (
                <tr key={b.id} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-[#F8FAFC]">{b.label}</div>
                    <div className="font-mono text-[11px] text-[#64748B]">{b.id}</div>
                  </td>
                  <td className={`px-4 py-2.5 font-mono font-medium ${stateColor(b.state)}`}>{b.state}</td>
                  <td className="px-4 py-2.5 text-[#CBD5E1]">{b.detail}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#CBD5E1]">
                    {b.consecutiveFailures}/{b.failureThreshold}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#94A3B8]">
                    {b.latencyMs !== null ? `${b.latencyMs} ms` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => void triggerBreakerAction(b.id, 'fail')}
                        className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#FCA5A5] hover:border-[#DC2626]/50"
                      >
                        <ZapOff className="h-3 w-3" />
                        Fail
                      </button>
                      {b.state === 'open' && (
                        <button
                          type="button"
                          onClick={() => void triggerBreakerAction(b.id, 'probe')}
                          className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#FCD34D] hover:border-[#D97706]/50"
                        >
                          <Activity className="h-3 w-3" />
                          Probe
                        </button>
                      )}
                      {(b.state !== 'closed' || b.consecutiveFailures > 0) && (
                        <button
                          type="button"
                          onClick={() => void triggerBreakerAction(b.id, 'recover')}
                          className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#86EFAC] hover:border-[#16A34A]/50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Recover
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {showMetrics && (
          <div className="overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#0B0E14]">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] bg-[#121721] px-4 py-2 text-xs">
              <span className="font-mono text-[#7DD3FC]">GET /api/metrics (Prometheus 0.0.4)</span>
              <button
                type="button"
                onClick={() => void handleCopyMetrics()}
                className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#CBD5E1]"
              >
                {copiedMetrics ? <Check className="h-3 w-3 text-[#4ADE80]" /> : <Copy className="h-3 w-3" />}
                <span>{copiedMetrics ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="max-h-56 overflow-auto p-4 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
              {metricsText || 'Loading metrics…'}
            </pre>
          </div>
        )}
      </section>

      {/* Runtime Contract Validator */}
      <section className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-[#F8FAFC]">
              <FileCheck2 className="h-4 w-4 text-[#38BDF8]" />
              Live Runtime Contract Validator
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Test JSON payloads strictly against server-side TypeScript contracts (<code className="text-[#CBD5E1]">POST /api/contracts/validate</code>).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={contract}
              aria-label="Select contract schema"
              onChange={(e) => handleSelectContract(e.target.value as ContractName)}
              className="min-h-[36px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 font-mono text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            >
              {CONTRACT_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={validating}
              onClick={() => void handleValidateContract()}
              className="min-h-[36px] whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              {validating ? 'Validating…' : 'Validate Contract'}
            </button>
          </div>
        </div>

        <label htmlFor="contract-payload-editor" className="sr-only">
          Contract JSON payload
        </label>
        <textarea
          id="contract-payload-editor"
          rows={6}
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          spellCheck={false}
          className="w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] p-3 font-mono text-xs leading-relaxed text-[#E2E8F0] focus:border-[#38BDF8] focus:outline-none"
        />

        {valResult && (
          <div
            className={`rounded-md border p-3 text-xs ${
              valResult.ok
                ? 'border-[#16A34A]/40 bg-[#16A34A]/10 text-[#86EFAC]'
                : 'border-[#DC2626]/40 bg-[#DC2626]/10 text-[#FCA5A5]'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              {valResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
              <span>{valResult.message}</span>
            </div>
            {valResult.issues.length > 0 && (
              <ul className="mt-2 space-y-1 font-mono text-[11px]">
                {valResult.issues.map((issue, idx) => (
                  <li key={`${issue.field}-${idx}`}>
                    {issue.field}: {issue.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
