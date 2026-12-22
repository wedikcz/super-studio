import { useState, useMemo, useEffect } from 'react';
import { ShieldCheck, Check, X, RotateCcw, ZapOff, Activity, Trash2, Plus, ScanSearch, AlertCircle } from 'lucide-react';
import type { ApprovalItem, AuditSeverity, CircuitBreakerRecord, DefensiveFinding, MemoryBlock } from '../lib/contracts';
import { attemptHalfOpenProbe, recordWorkerFailure, recordWorkerSuccess, summarizeClusterHealth } from '../lib/circuitBreaker';
import { SAMPLE_AUDIT_SNIPPET, mergeDefensiveFindings, type ScanLanguage } from '../lib/sastScanner';
import { ApiGatewayPanel } from './ApiGatewayPanel';
import { ProductionOpsPanel } from './ProductionOpsPanel';
import { McpPluginsPanel } from './McpPluginsPanel';
import { FrontierBenchmarkPanel } from './FrontierBenchmarkPanel';
import { WorkspaceSaasPanel } from './WorkspaceSaasPanel';

interface ControlViewProps {
  breakers: CircuitBreakerRecord[];
  setBreakers: React.Dispatch<React.SetStateAction<CircuitBreakerRecord[]>>;
  approvals: ApprovalItem[];
  setApprovals: React.Dispatch<React.SetStateAction<ApprovalItem[]>>;
  findings: DefensiveFinding[];
  setFindings: React.Dispatch<React.SetStateAction<DefensiveFinding[]>>;
  memoryBlocks: MemoryBlock[];
  setMemoryBlocks: React.Dispatch<React.SetStateAction<MemoryBlock[]>>;
}

const SEVERITY_ORDER: Record<AuditSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export function ControlView({
  breakers,
  setBreakers,
  approvals,
  setApprovals,
  findings,
  setFindings,
  memoryBlocks,
  setMemoryBlocks,
}: ControlViewProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | AuditSeverity>('all');
  const [findingQuery, setFindingQuery] = useState('');
  const [newMemLabel, setNewMemLabel] = useState('');
  const [newMemContent, setNewMemContent] = useState('');
  const [memError, setMemError] = useState<string | null>(null);
  const [scanPath, setScanPath] = useState('infra/Dockerfile');
  const [scanLang, setScanLang] = useState<ScanLanguage>('auto');
  const [scanCode, setScanCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const overallHealth = useMemo(() => summarizeClusterHealth(breakers), [breakers]);
  const pendingCount = useMemo(() => approvals.filter((a) => a.status === 'pending').length, [approvals]);

  const filteredFindings = useMemo(() => {
    const q = findingQuery.trim().toLowerCase();
    return findings
      .filter((f) => (severityFilter === 'all' ? true : f.severity === severityFilter))
      .filter(
        (f) =>
          !q ||
          f.title.toLowerCase().includes(q) ||
          f.filePath.toLowerCase().includes(q) ||
          f.tool.toLowerCase().includes(q) ||
          f.ruleId.toLowerCase().includes(q)
      )
      .sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]);
  }, [findings, severityFilter, findingQuery]);

  const gatePassed = !findings.some((f) => f.severity === 'critical' || f.severity === 'high');

  const handleFail = (worker: CircuitBreakerRecord['worker']) => {
    setBreakers((prev) =>
      prev.map((b) => (b.worker === worker ? recordWorkerFailure(b, 'Simulated heartbeat timeout') : b))
    );
  };

  const handleProbe = (worker: CircuitBreakerRecord['worker']) => {
    setBreakers((prev) => prev.map((b) => (b.worker === worker ? attemptHalfOpenProbe(b) : b)));
  };

  const handleRecover = (worker: CircuitBreakerRecord['worker']) => {
    setBreakers((prev) => prev.map((b) => (b.worker === worker ? recordWorkerSuccess(b, 32) : b)));
  };

  useEffect(() => {
    let active = true;
    fetch('/api/memory')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; blocks?: MemoryBlock[] } | null) => {
        if (active && d?.ok && Array.isArray(d.blocks)) setMemoryBlocks(d.blocks);
      })
      .catch(() => {});
    fetch('/api/approvals')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; approvals?: ApprovalItem[] } | null) => {
        if (active && d?.ok && Array.isArray(d.approvals)) setApprovals(d.approvals);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [setMemoryBlocks, setApprovals]);

  const handleDecision = async (id: string, status: 'approved' | 'rejected') => {
    setApprovals((prev) =>
      prev.map((a) => (a.id === id ? { ...a, status, decidedAt: new Date().toISOString() } : a))
    );
    try {
      const resp = await fetch('/api/approvals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      });
      const data = (await resp.json()) as { ok?: boolean; approvals?: ApprovalItem[] };
      if (resp.ok && data.ok && Array.isArray(data.approvals)) setApprovals(data.approvals);
    } catch {
      // local state updated cleanly
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newMemLabel.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_');
    const content = newMemContent.trim();
    if (!label || !content) {
      setMemError('Both label and content are required.');
      return;
    }
    setMemError(null);
    try {
      const resp = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', label, content }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        blocks?: MemoryBlock[];
        error?: { message?: string } | string;
      };
      if (resp.ok && data.ok && Array.isArray(data.blocks)) {
        setMemoryBlocks(data.blocks);
      } else if (!resp.ok) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || 'Failed to save memory block.';
        setMemError(msg);
        return;
      }
    } catch {
      setMemoryBlocks((prev) => [
        ...prev,
        {
          id: `mem-${Date.now()}`,
          workspaceId: 'default',
          label,
          tier: 'core_project',
          content,
          readOnly: false,
          updatedAt: new Date().toISOString(),
        },
      ]);
    }
    setNewMemLabel('');
    setNewMemContent('');
  };

  const handleDeleteMemory = async (id: string) => {
    setMemoryBlocks((prev) => prev.filter((b) => b.id !== id));
    try {
      const resp = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      });
      const data = (await resp.json()) as { ok?: boolean; blocks?: MemoryBlock[] };
      if (resp.ok && data.ok && Array.isArray(data.blocks)) setMemoryBlocks(data.blocks);
    } catch {
      // local removal already applied
    }
  };

  const handleRunDefensiveAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = scanCode.trim();
    if (!code || scanning) return;
    setScanning(true);
    setScanError(null);
    setScanSummary(null);
    try {
      const resp = await fetch('/api/security/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, filePath: scanPath.trim() || 'snippet', language: scanLang }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        summary?: string;
        aiAugmented?: boolean;
        aiNotice?: string;
        findings?: DefensiveFinding[];
        error?: { message?: string } | string;
      };
      if (!resp.ok || data.ok === false) {
        const msg = typeof data.error === 'string' ? data.error : data.error?.message;
        setScanError(msg || `Defensive audit failed (${resp.status}).`);
        return;
      }
      const next = Array.isArray(data.findings) ? data.findings : [];
      setFindings((prev) => mergeDefensiveFindings(next, prev));
      const suffix = data.aiAugmented ? ' · enriched with gemini-helium' : data.aiNotice ? ` · ${data.aiNotice}` : '';
      setScanSummary(`${data.summary || `Completed scan (${next.length} findings).`}${suffix}`);
    } catch (err: unknown) {
      setScanError(err instanceof Error ? err.message : 'Network error calling /api/security/audit.');
    } finally {
      setScanning(false);
    }
  };

  const stateColor = (state: CircuitBreakerRecord['state']) =>
    state === 'closed' ? 'text-[#4ADE80]' : state === 'half_open' ? 'text-[#FCD34D]' : 'text-[#F87171]';

  const sevColor = (sev: AuditSeverity) =>
    sev === 'critical' || sev === 'high'
      ? 'text-[#F87171]'
      : sev === 'medium'
      ? 'text-[#FCD34D]'
      : 'text-[#94A3B8]';

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-8 px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
            Control Room &amp; Defensive Audit
          </h1>
          <p className="mt-1.5 max-w-3xl text-sm text-[#94A3B8]">
            Inject worker faults to verify graceful degradation, resolve human-in-the-loop approvals, review defensive SAST findings, and manage persistent memory.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-[#CBD5E1]">
          <span>Cluster: {overallHealth}</span>
          <span aria-hidden="true">·</span>
          <span>Pending approvals: {pendingCount}</span>
          <span aria-hidden="true">·</span>
          <span>Audit gate: {gatePassed ? 'pass' : 'review high'}</span>
        </div>
      </div>

      {/* Multi-Tenant SaaS Workspaces, SHA-256 Scoped API Keys & Credit Usage Ledger */}
      <WorkspaceSaasPanel />

      {/* Live Production API Gateway & OpenAPI Console */}
      <ApiGatewayPanel />

      {/* Live Server Subsystem Breakers, Prometheus Metrics & Runtime Contract Validator */}
      <ProductionOpsPanel />

      {/* Live Frontier Parity Benchmark & Competitor Comparison */}
      <FrontierBenchmarkPanel />

      {/* Plug-in Modules & All-MCP JSON-RPC 2.0 Hub */}
      <McpPluginsPanel />

      {/* Circuit Breaker Registry */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Circuit Breaker Registry</h2>
          <span className="text-xs text-[#64748B]">Client UI fault-drill table</span>
        </div>
        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
                <th className="px-4 py-2.5 font-medium">Worker</th>
                <th className="px-4 py-2.5 font-medium">Placement</th>
                <th className="px-4 py-2.5 font-medium">State</th>
                <th className="px-4 py-2.5 text-right font-medium">Failures</th>
                <th className="px-4 py-2.5 text-right font-medium">Queue</th>
                <th className="px-4 py-2.5 text-right font-medium">Latency</th>
                <th className="px-4 py-2.5 text-right font-medium">Controls</th>
              </tr>
            </thead>
            <tbody>
              {breakers.map((b) => (
                <tr key={b.worker} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0 hover:bg-[#181F2C]/60">
                  <td className="px-4 py-2.5 font-mono text-[#F8FAFC]">{b.worker}</td>
                  <td className="px-4 py-2.5 text-[#94A3B8]">{b.nodeLocation}</td>
                  <td className={`px-4 py-2.5 font-mono font-medium ${stateColor(b.state)}`}>{b.state}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#CBD5E1]">
                    {b.consecutiveFailures}/{b.failureThreshold}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#CBD5E1]">{b.queueDepth}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#94A3B8]">
                    {b.latencyMs !== null ? `${b.latencyMs} ms` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleFail(b.worker)}
                        aria-label={`Simulate failure for ${b.worker}`}
                        className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#FCA5A5] hover:border-[#DC2626]/50"
                      >
                        <ZapOff className="h-3 w-3" />
                        Fail
                      </button>
                      {b.state === 'open' && (
                        <button
                          type="button"
                          onClick={() => handleProbe(b.worker)}
                          aria-label={`Probe ${b.worker}`}
                          className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#FCD34D] hover:border-[#D97706]/50"
                        >
                          <Activity className="h-3 w-3" />
                          Probe
                        </button>
                      )}
                      {b.state !== 'closed' && (
                        <button
                          type="button"
                          onClick={() => handleRecover(b.worker)}
                          aria-label={`Recover ${b.worker}`}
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
      </section>

      {/* Approval Inbox */}
      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Approval Inbox (Human-in-the-Loop Gates)</h2>
        <div className="divide-y divide-[rgba(148,163,184,0.12)] rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
          {approvals.map((item) => (
            <div key={item.id} className="flex flex-col justify-between gap-4 p-4 md:flex-row md:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
                  <span className="font-mono text-[#F8FAFC]">{item.riskLevel} risk</span>
                  <span aria-hidden="true">·</span>
                  <span>Snapshot ready: {item.backupSnapshotReady ? 'yes' : 'no'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">Status: {item.status}</span>
                </div>
                <p className="mt-1 text-sm text-[#E2E8F0]">{item.proposedAction}</p>
                <p className="mt-1 font-mono text-xs text-[#64748B]">{item.affectedResources.join(' · ')}</p>
              </div>
              {item.status === 'pending' && (
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDecision(item.id, 'rejected')}
                    aria-label={`Reject ${item.id}`}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[rgba(148,163,184,0.2)] px-3 py-1.5 text-xs text-[#FCA5A5] hover:bg-[#DC2626]/10"
                  >
                    <X className="h-3.5 w-3.5" />
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDecision(item.id, 'approved')}
                    aria-label={`Approve ${item.id}`}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-[#F8FAFC] hover:bg-[#15803D]"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Defensive Security & Static Analysis Console */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#38BDF8]" />
            <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Defensive Security &amp; SAST Findings</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={findingQuery}
              onChange={(e) => setFindingQuery(e.target.value)}
              placeholder="Filter rules or paths…"
              aria-label="Filter defensive audit findings"
              className="min-h-[36px] rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-1 rounded bg-[#121721] p-1">
              {(['all', 'critical', 'high', 'medium', 'low', 'info'] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    severityFilter === sev ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8]'
                  }`}
                >
                  {sev}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Hybrid Deterministic + AI Defensive Code Auditor */}
        <form
          onSubmit={(e) => void handleRunDefensiveAudit(e)}
          className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4"
        >
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <div className="text-xs text-[#94A3B8]">
              Paste a Dockerfile, Python/FastAPI, TypeScript, or YAML snippet for hybrid rule-engine +{' '}
              <span className="font-mono text-[#CBD5E1]">gemini-helium</span> defensive review.
            </div>
            <button
              type="button"
              onClick={() => {
                setScanPath('infra/Dockerfile');
                setScanLang('auto');
                setScanCode(SAMPLE_AUDIT_SNIPPET);
                setScanError(null);
              }}
              className="self-start whitespace-nowrap text-xs text-[#7DD3FC] hover:underline sm:self-auto"
            >
              Load sample snippet
            </button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={scanPath}
              onChange={(e) => setScanPath(e.target.value)}
              aria-label="Snippet file path"
              placeholder="infra/Dockerfile"
              className="min-h-[36px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 font-mono text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
            <select
              value={scanLang}
              onChange={(e) => setScanLang(e.target.value as ScanLanguage)}
              aria-label="Snippet language"
              className="min-h-[36px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none sm:w-40"
            >
              <option value="auto">Auto-detect</option>
              <option value="dockerfile">Dockerfile</option>
              <option value="python">Python</option>
              <option value="typescript">TypeScript</option>
              <option value="yaml">YAML</option>
            </select>
          </div>
          <textarea
            rows={4}
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            aria-label="Code snippet for defensive audit"
            placeholder="Paste Dockerfile, FastAPI route, Express handler, or Compose YAML…"
            className="w-full rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] p-3 font-mono text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#94A3B8]">
              {scanSummary || 'Defensive-only checks: secrets, shell injection, raw HTML sinks, root images, TLS.'}
            </span>
            <button
              type="submit"
              disabled={scanning || !scanCode.trim()}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <ScanSearch className="h-3.5 w-3.5" />
              <span>{scanning ? 'Auditing…' : 'Run Defensive Audit'}</span>
            </button>
          </div>
          {scanError && (
            <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{scanError}</span>
            </div>
          )}
        </form>

        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
                <th className="px-4 py-2.5 font-medium">Severity</th>
                <th className="px-4 py-2.5 font-medium">Tool</th>
                <th className="px-4 py-2.5 font-medium">Finding &amp; Remediation</th>
                <th className="px-4 py-2.5 font-medium">Location</th>
              </tr>
            </thead>
            <tbody>
              {filteredFindings.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-[#94A3B8]">
                    No findings match the current filter.
                  </td>
                </tr>
              ) : (
                filteredFindings.map((f) => (
                  <tr key={f.id} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0 align-top">
                    <td className={`px-4 py-3 font-mono font-semibold ${sevColor(f.severity)}`}>{f.severity}</td>
                    <td className="px-4 py-3 font-mono text-[#CBD5E1]">{f.tool}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#F8FAFC]">{f.title}</div>
                      <div className="mt-1 text-[#94A3B8]">{f.remediation}</div>
                      <div className="mt-1 font-mono text-[11px] text-[#64748B]">
                        {f.ruleId}
                        {f.cweId ? ` · ${f.cweId}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[#94A3B8]">
                      {f.filePath}
                      {f.lineNumber ? `:${f.lineNumber}` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Persistent Episodic Memory (Letta-style) */}
      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Persistent Workspace Memory (Letta Blocks)</h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {memoryBlocks.map((block) => (
            <div key={block.id} className="flex flex-col justify-between rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-[#94A3B8]">
                  <span className="font-mono text-[#7DD3FC]">{block.label}</span>
                  <span>{block.tier}</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">{block.content}</p>
              </div>
              {!block.readOnly && (
                <div className="mt-3 flex justify-end border-t border-[rgba(148,163,184,0.1)] pt-2">
                  <button
                    type="button"
                    onClick={() => handleDeleteMemory(block.id)}
                    aria-label={`Delete memory block ${block.label}`}
                    className="inline-flex items-center gap-1 text-xs text-[#FCA5A5] hover:underline"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        <form onSubmit={handleAddMemory} className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 sm:flex-row">
          <input
            type="text"
            value={newMemLabel}
            onChange={(e) => setNewMemLabel(e.target.value)}
            placeholder="Block label (e.g. deployment_notes)"
            aria-label="Memory block label"
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] sm:w-56"
          />
          <input
            type="text"
            value={newMemContent}
            onChange={(e) => setNewMemContent(e.target.value)}
            placeholder="Persistent workspace fact injected into Executive Chat…"
            aria-label="Memory block content"
            className="min-h-[38px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B]"
          />
          <button
            type="submit"
            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
          >
            <Plus className="h-3.5 w-3.5" />
            Save Block
          </button>
        </form>
        {memError && <p className="text-xs text-[#FCA5A5]">{memError}</p>}
      </section>
    </div>
  );
}
