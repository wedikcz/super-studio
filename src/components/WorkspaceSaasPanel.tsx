import { useState, useEffect, useCallback } from 'react';
import {
  KeyRound,
  Building2,
  Coins,
  Plus,
  Copy,
  Check,
  Trash2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import type {
  ApiKeyScope,
  CreditLedgerEntry,
  WorkspaceAccount,
  WorkspacePlanTier,
  WorkspaceUsageSummary,
} from '../lib/saasCore';

interface MaskedApiKey {
  id: string;
  workspaceId: string;
  label: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const ALL_SCOPES: ApiKeyScope[] = [
  'v1:chat',
  'v1:embeddings',
  'v1:messages',
  'mcp:read',
  'mcp:write',
  'infra:read',
];

const PLAN_OPTIONS: WorkspacePlanTier[] = ['free', 'starter', 'pro', 'team', 'enterprise'];

function parseErrorText(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim()) return err;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return fallback;
}

export function WorkspaceSaasPanel() {
  const [workspaces, setWorkspaces] = useState<WorkspaceAccount[]>([]);
  const [selectedWsId, setSelectedWsId] = useState<string>('ws-default');
  const [keys, setKeys] = useState<MaskedApiKey[]>([]);
  const [usageSummary, setUsageSummary] = useState<WorkspaceUsageSummary | null>(null);
  const [ledger, setLedger] = useState<CreditLedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newWsName, setNewWsName] = useState('');
  const [newWsTier, setNewWsTier] = useState<WorkspacePlanTier>('pro');
  const [newKeyLabel, setNewKeyLabel] = useState('Production Gateway Client');
  const [selectedScopes, setSelectedScopes] = useState<ApiKeyScope[]>([
    'v1:chat',
    'v1:embeddings',
    'v1:messages',
    'mcp:read',
  ]);
  const [secretOnce, setSecretOnce] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const activeWorkspace = workspaces.find((w) => w.id === selectedWsId) ?? workspaces[0] ?? null;

  const refreshWorkspaceData = useCallback(async (wsIdToLoad?: string) => {
    setLoading(true);
    setError(null);
    try {
      const wsResp = await fetch('/api/workspaces');
      const wsData = (await wsResp.json()) as {
        ok?: boolean;
        workspaces?: WorkspaceAccount[];
        error?: unknown;
      };
      if (!wsResp.ok || !Array.isArray(wsData.workspaces)) {
        setError(parseErrorText(wsData.error, `Failed to load workspaces (${wsResp.status}).`));
        return;
      }
      setWorkspaces(wsData.workspaces);
      const effectiveWsId =
        wsIdToLoad && wsData.workspaces.some((w) => w.id === wsIdToLoad)
          ? wsIdToLoad
          : wsData.workspaces.some((w) => w.id === selectedWsId)
            ? selectedWsId
            : wsData.workspaces[0]?.id || 'ws-default';
      setSelectedWsId(effectiveWsId);

      const [keysResp, usageResp] = await Promise.all([
        fetch(`/api/keys?workspaceId=${encodeURIComponent(effectiveWsId)}`),
        fetch(`/api/usage?workspaceId=${encodeURIComponent(effectiveWsId)}`),
      ]);
      const keysData = (await keysResp.json()) as { ok?: boolean; keys?: MaskedApiKey[] };
      const usageData = (await usageResp.json()) as {
        ok?: boolean;
        summary?: WorkspaceUsageSummary;
        ledger?: CreditLedgerEntry[];
      };

      if (keysResp.ok && Array.isArray(keysData.keys)) setKeys(keysData.keys);
      if (usageResp.ok && usageData.summary) {
        setUsageSummary(usageData.summary);
        setLedger(Array.isArray(usageData.ledger) ? usageData.ledger : []);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reach workspace SaaS endpoints.');
    } finally {
      setLoading(false);
    }
  }, [selectedWsId]);

  useEffect(() => {
    void refreshWorkspaceData();
  }, [refreshWorkspaceData]);

  const handleSelectWorkspace = (id: string) => {
    setSelectedWsId(id);
    setSecretOnce(null);
    void refreshWorkspaceData(id);
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newWsName.trim();
    if (!name) return;
    setError(null);
    try {
      const resp = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name, planTier: newWsTier }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        workspace?: WorkspaceAccount;
        error?: unknown;
      };
      if (!resp.ok || !data.ok || !data.workspace) {
        setError(parseErrorText(data.error, `Workspace creation failed (${resp.status}).`));
        return;
      }
      setNewWsName('');
      await refreshWorkspaceData(data.workspace.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error creating workspace.');
    }
  };

  const handleUpgradePlan = async (planTier: WorkspacePlanTier) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const resp = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upgrade', id: activeWorkspace.id, planTier }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: unknown };
      if (!resp.ok || !data.ok) {
        setError(parseErrorText(data.error, 'Plan update failed.'));
        return;
      }
      await refreshWorkspaceData(activeWorkspace.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error upgrading plan.');
    }
  };

  const handleTopUpCredits = async () => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const resp = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'topup', id: activeWorkspace.id, amount: 25_000 }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: unknown };
      if (!resp.ok || !data.ok) {
        setError(parseErrorText(data.error, 'Credit top-up failed.'));
        return;
      }
      await refreshWorkspaceData(activeWorkspace.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error topping up credits.');
    }
  };

  const toggleScope = (scope: ApiKeyScope) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleIssueKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError(null);
    try {
      const resp = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          workspaceId: activeWorkspace.id,
          label: newKeyLabel.trim() || 'Gateway Client Key',
          scopes: selectedScopes.length > 0 ? selectedScopes : ['v1:chat', 'v1:embeddings'],
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        secretOnce?: string;
        error?: unknown;
      };
      if (!resp.ok || !data.ok) {
        setError(parseErrorText(data.error, `Failed issuing API key (${resp.status}).`));
        return;
      }
      setSecretOnce(data.secretOnce ?? null);
      setCopiedSecret(false);
      await refreshWorkspaceData(activeWorkspace.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error issuing API key.');
    }
  };

  const handleRevokeKey = async (id: string) => {
    setError(null);
    try {
      const resp = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke', id }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: unknown };
      if (!resp.ok || !data.ok) {
        setError(parseErrorText(data.error, 'Failed revoking API key.'));
        return;
      }
      await refreshWorkspaceData(activeWorkspace?.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error revoking API key.');
    }
  };

  const handleCopySecret = async () => {
    if (!secretOnce) return;
    try {
      await navigator.clipboard.writeText(secretOnce);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 1600);
    } catch {
      // Clipboard blocked in non-HTTPS iframe context
    }
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 shrink-0 text-[#38BDF8]" />
          <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">
            Multi-Tenant Workspaces, SHA-256 API Keys &amp; Credit Ledger
          </h2>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refreshWorkspaceData(activeWorkspace?.id)}
          className="inline-flex min-h-[36px] items-center gap-1.5 self-start rounded-md border border-[rgba(148,163,184,0.2)] px-3 text-xs font-medium text-[#E2E8F0] hover:bg-[#181F2C] disabled:opacity-50 sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync Usage</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-3 text-xs text-[#FCA5A5]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Workspace Summary + Quota Strip */}
      <div className="grid grid-cols-1 gap-4 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:grid-cols-12">
        <div className="flex flex-col gap-2 lg:col-span-5">
          <label htmlFor="active-workspace-select" className="text-[11px] font-medium text-[#64748B]">
            Active tenant workspace
          </label>
          <div className="flex flex-wrap gap-2">
            <select
              id="active-workspace-select"
              value={activeWorkspace?.id ?? 'ws-default'}
              onChange={(e) => handleSelectWorkspace(e.target.value)}
              className="min-h-[36px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.planTier} · {ws.creditsRemaining.toLocaleString()} cr)
                </option>
              ))}
            </select>
            <select
              aria-label="Workspace plan tier"
              value={activeWorkspace?.planTier ?? 'pro'}
              onChange={(e) => void handleUpgradePlan(e.target.value as WorkspacePlanTier)}
              className="min-h-[36px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 font-mono text-xs text-[#7DD3FC] focus:border-[#38BDF8] focus:outline-none"
            >
              {PLAN_OPTIONS.map((tier) => (
                <option key={tier} value={tier}>
                  Plan: {tier}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleTopUpCredits()}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded border border-[#38BDF8]/40 bg-[#0B0E14] px-3 text-xs font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/10"
            >
              <Coins className="h-3.5 w-3.5" />
              <span>+25,000 cr</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:col-span-7">
          <div className="rounded border border-[rgba(148,163,184,0.12)] bg-[#0B0E14] p-2.5">
            <div className="text-[11px] text-[#64748B]">Credits remaining</div>
            <div className="mt-1 font-mono text-xs font-semibold tabular-nums text-[#4ADE80]">
              {(usageSummary?.creditsRemaining ?? activeWorkspace?.creditsRemaining ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded border border-[rgba(148,163,184,0.12)] bg-[#0B0E14] p-2.5">
            <div className="text-[11px] text-[#64748B]">Monthly limit</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">
              {(usageSummary?.monthlyCreditLimit ?? activeWorkspace?.monthlyCreditLimit ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded border border-[rgba(148,163,184,0.12)] bg-[#0B0E14] p-2.5">
            <div className="text-[11px] text-[#64748B]">Metered requests</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">
              {usageSummary?.requestsCount ?? 0}
            </div>
          </div>
          <div className="rounded border border-[rgba(148,163,184,0.12)] bg-[#0B0E14] p-2.5">
            <div className="text-[11px] text-[#64748B]">Total tokens billed</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">
              {((usageSummary?.totalPromptTokens ?? 0) + (usageSummary?.totalCompletionTokens ?? 0)).toLocaleString()}
            </div>
          </div>
        </div>
      </div>

      {/* Create Workspace + Issue Scoped Key */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <form
          onSubmit={(e) => void handleCreateWorkspace(e)}
          className="flex flex-col justify-between gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:col-span-5"
        >
          <div>
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Provision New Tenant Workspace</h3>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Isolate credit quotas, API keys, and audit telemetry per team or customer deployment.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              placeholder="e.g. Acme EU AI Ops"
              aria-label="New workspace name"
              className="min-h-[36px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
            <select
              aria-label="New workspace plan tier"
              value={newWsTier}
              onChange={(e) => setNewWsTier(e.target.value as WorkspacePlanTier)}
              className="min-h-[36px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            >
              {PLAN_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!newWsName.trim()}
              className="inline-flex min-h-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded bg-[#38BDF8] px-3.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Tenant</span>
            </button>
          </div>
        </form>

        <form
          onSubmit={(e) => void handleIssueKey(e)}
          className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:col-span-7"
        >
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#F8FAFC]">
              <KeyRound className="h-3.5 w-3.5 text-[#38BDF8]" />
              <span>Issue SHA-256 Scoped API Key</span>
            </h3>
            <span className="font-mono text-[11px] text-[#64748B]">Only SHA-256 digest stored on disk</span>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={newKeyLabel}
              onChange={(e) => setNewKeyLabel(e.target.value)}
              aria-label="API key label"
              placeholder="Production Gateway Client"
              className="min-h-[36px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex min-h-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Issue Bearer Key</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {ALL_SCOPES.map((scope) => {
              const checked = selectedScopes.includes(scope);
              return (
                <button
                  key={scope}
                  type="button"
                  onClick={() => toggleScope(scope)}
                  aria-pressed={checked}
                  className={`rounded border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                    checked
                      ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                      : 'border-[rgba(148,163,184,0.18)] bg-[#0B0E14] text-[#64748B]'
                  }`}
                >
                  {scope}
                </button>
              );
            })}
          </div>
        </form>
      </div>

      {secretOnce && (
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-[#16A34A]/50 bg-[#16A34A]/10 p-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#86EFAC]">
              New API Key Issued (shown once — copy now):
            </div>
            <div className="mt-1 break-all font-mono text-xs text-[#F8FAFC]">{secretOnce}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopySecret()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[#16A34A]/50 bg-[#0B0E14] px-3 text-xs text-[#86EFAC] hover:bg-[#16A34A]/20"
            >
              {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedSecret ? 'Copied' : 'Copy Key'}</span>
            </button>
            <button
              type="button"
              onClick={() => setSecretOnce(null)}
              className="min-h-[34px] rounded border border-[rgba(148,163,184,0.2)] px-3 text-xs text-[#CBD5E1]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Issued Keys & Usage Ledger Tables */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] xl:col-span-6">
          <div className="border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5 text-xs font-medium text-[#CBD5E1]">
            Workspace API Keys ({keys.length})
          </div>
          <table className="w-full min-w-[460px] text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(148,163,184,0.12)] text-[#64748B]">
                <th className="px-3.5 py-2 font-medium">Label &amp; Prefix</th>
                <th className="px-3.5 py-2 font-medium">Scopes</th>
                <th className="px-3.5 py-2 font-medium">Status</th>
                <th className="px-3.5 py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3.5 py-5 text-center text-[#94A3B8]">
                    No scoped Bearer keys issued for this workspace yet.
                  </td>
                </tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.id} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                    <td className="px-3.5 py-2.5">
                      <div className="font-medium text-[#F8FAFC]">{k.label}</div>
                      <div className="font-mono text-[11px] text-[#64748B]">{k.keyPrefix}</div>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#94A3B8]">
                      {k.scopes.join(', ')}
                    </td>
                    <td className={`px-3.5 py-2.5 font-mono ${k.revokedAt ? 'text-[#F87171]' : 'text-[#4ADE80]'}`}>
                      {k.revokedAt ? 'revoked' : 'active'}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      {!k.revokedAt && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeKey(k.id)}
                          className="inline-flex items-center gap-1 text-xs text-[#FCA5A5] hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] xl:col-span-6">
          <div className="border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5 text-xs font-medium text-[#CBD5E1]">
            Metered Token &amp; Credit Ledger ({ledger.length})
          </div>
          <table className="w-full min-w-[460px] text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(148,163,184,0.12)] text-[#64748B]">
                <th className="px-3.5 py-2 font-medium">Endpoint</th>
                <th className="px-3.5 py-2 font-medium">Model</th>
                <th className="px-3.5 py-2 text-right font-medium">Tokens</th>
                <th className="px-3.5 py-2 text-right font-medium">Credits</th>
              </tr>
            </thead>
            <tbody>
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3.5 py-5 text-center text-[#94A3B8]">
                    No metered inference calls recorded yet. Call /v1/embeddings or /v1/chat/completions.
                  </td>
                </tr>
              ) : (
                ledger.slice(0, 12).map((entry) => (
                  <tr key={entry.id} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                    <td className="px-3.5 py-2.5 font-mono text-[#7DD3FC]">{entry.endpoint}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[#CBD5E1]">{entry.modelId}</td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#94A3B8]">
                      {(entry.promptTokens + entry.completionTokens).toLocaleString()}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#FCD34D]">
                      -{entry.creditCost}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
