import { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Download, Play, Server, AlertCircle, Copy, Check } from 'lucide-react';
import type { GatewayTelemetrySnapshot } from '../lib/apiGateway';

interface GatewayStatusPayload {
  ok: boolean;
  model: string;
  geminiConfigured: boolean;
  uptimeSeconds: number;
  rateLimits: {
    aiPerMinute: number;
    readPerMinute: number;
  };
  activeRateBuckets: number;
  telemetry: GatewayTelemetrySnapshot;
  timestamp: string;
}

interface ProbeOutput {
  endpoint: string;
  status: number;
  requestId: string;
  latencyMs: number;
  body: string;
}

type ProviderTab =
  | 'openai_chat'
  | 'openai_responses'
  | 'openai_embeddings'
  | 'anthropic_messages'
  | 'google_stream'
  | 'agent_tools';

interface ProviderSpec {
  id: ProviderTab;
  label: string;
  method: 'POST';
  path: string;
  body: Record<string, unknown>;
}

const PROVIDER_SPECS: ProviderSpec[] = [
  {
    id: 'openai_chat',
    label: 'OpenAI Chat',
    method: 'POST',
    path: '/v1/chat/completions',
    body: {
      model: 'gemini-helium',
      stream: false,
      messages: [{ role: 'user', content: 'State one benefit of non-root Docker images in 1 sentence.' }],
    },
  },
  {
    id: 'openai_responses',
    label: 'OpenAI Responses',
    method: 'POST',
    path: '/v1/responses',
    body: {
      model: 'gemini-helium',
      instructions: 'Respond in one concise technical sentence.',
      input: 'What does a circuit breaker prevent in hybrid GPU deployments?',
    },
  },
  {
    id: 'openai_embeddings',
    label: 'OpenAI Embeddings',
    method: 'POST',
    path: '/v1/embeddings',
    body: {
      model: 'bge-m3-hybrid',
      dimensions: 384,
      input: ['Tailscale zero-egress firewall ACL hardening'],
    },
  },
  {
    id: 'anthropic_messages',
    label: 'Anthropic Messages',
    method: 'POST',
    path: '/v1/messages',
    body: {
      model: 'claude-compatible',
      max_tokens: 256,
      system: 'Respond concisely.',
      messages: [{ role: 'user', content: 'Why pin container images by digest?' }],
    },
  },
  {
    id: 'google_stream',
    label: 'Google SSE',
    method: 'POST',
    path: '/api/chat/stream',
    body: {
      prompt: 'Give one short sentence on LightRAG vs naive vector search.',
      highThinking: false,
    },
  },
  {
    id: 'agent_tools',
    label: 'Tool Agent',
    method: 'POST',
    path: '/api/agent/tools',
    body: {
      prompt: 'Check which routes this studio gateway exposes and summarize them in one sentence.',
    },
  },
];

export function ApiGatewayPanel() {
  const [status, setStatus] = useState<GatewayStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeOutput | null>(null);
  const [probing, setProbing] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState<ProviderTab>('openai_chat');
  const [copiedCurl, setCopiedCurl] = useState(false);

  const selectedSpec = PROVIDER_SPECS.find((s) => s.id === activeProvider) ?? PROVIDER_SPECS[0];
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const curlSnippet = `curl -sS -X POST "${origin}${selectedSpec.path}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(selectedSpec.body)}'`;

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/gateway/status');
      const data = (await resp.json()) as GatewayStatusPayload & { error?: { message?: string } | string };
      if (!resp.ok || !data.ok) {
        const msg = typeof data.error === 'string' ? data.error : data.error?.message;
        setError(msg || `Gateway status request failed (${resp.status}).`);
        return;
      }
      setStatus(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reach /api/gateway/status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleProbeGet = async (endpoint: string) => {
    setProbing(endpoint);
    setError(null);
    const started = performance.now();
    try {
      const resp = await fetch(endpoint);
      const latencyMs = Math.round(performance.now() - started);
      const requestId = resp.headers.get('x-request-id') ?? '—';
      const json = await resp.json();
      setProbe({
        endpoint: `GET ${endpoint}`,
        status: resp.status,
        requestId,
        latencyMs,
        body: JSON.stringify(json, null, 2).slice(0, 3200),
      });
      await loadStatus();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed probing ${endpoint}`);
    } finally {
      setProbing(null);
    }
  };

  const handleRunParityTest = async () => {
    setProbing(selectedSpec.path);
    setError(null);
    const started = performance.now();
    try {
      const resp = await fetch(selectedSpec.path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selectedSpec.body),
      });
      const requestId = resp.headers.get('x-request-id') ?? '—';
      const contentType = resp.headers.get('content-type') ?? '';
      let displayBody = '';
      if (contentType.includes('text/event-stream')) {
        displayBody = (await resp.text()).slice(0, 3200);
      } else {
        const json = (await resp.json()) as Record<string, unknown>;
        const formatted = JSON.stringify(
          json,
          (_k, v) =>
            Array.isArray(v) && v.length > 16 && typeof v[0] === 'number'
              ? [...v.slice(0, 4), `... (${v.length} dimensions)`]
              : v,
          2
        );
        displayBody = formatted.slice(0, 3200);
      }
      const latencyMs = Math.round(performance.now() - started);
      setProbe({
        endpoint: `POST ${selectedSpec.path}`,
        status: resp.status,
        requestId,
        latencyMs,
        body: displayBody,
      });
      await loadStatus();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed calling ${selectedSpec.path}`);
    } finally {
      setProbing(null);
    }
  };

  const handleCopyCurl = async () => {
    try {
      await navigator.clipboard.writeText(curlSnippet);
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1400);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const handleDownloadOpenApi = async () => {
    setError(null);
    try {
      const resp = await fetch('/api/openapi.json');
      if (!resp.ok) {
        setError(`Failed to fetch openapi.json (${resp.status}).`);
        return;
      }
      const text = await resp.text();
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'openapi.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to download OpenAPI spec.');
    }
  };

  const statusColor = (code: number) =>
    code >= 500 ? 'text-[#F87171]' : code >= 400 ? 'text-[#FCD34D]' : 'text-[#4ADE80]';

  const formatUptime = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return mins > 0 ? `${mins}m ${remSec}s` : `${remSec}s`;
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2">
          <Server className="h-5 w-5 text-[#38BDF8]" />
          <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Production API Gateway &amp; OpenAPI 3.1</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadStatus()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[rgba(148,163,184,0.2)] px-3 text-xs font-medium text-[#E2E8F0] hover:bg-[#181F2C] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadOpenApi()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-[#38BDF8] px-3 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download openapi.json</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-3 text-xs text-[#FCA5A5]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Real Server Summary Metrics */}
      {status && (
        <div className="grid grid-cols-2 gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <div className="text-[11px] text-[#64748B]">Active model</div>
            <div className="mt-1 font-mono text-xs font-medium text-[#7DD3FC]">{status.model}</div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Uptime</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">{formatUptime(status.uptimeSeconds)}</div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Rate limit (AI / Read)</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">
              {status.rateLimits.aiPerMinute} / {status.rateLimits.readPerMinute} min
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Total requests</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">{status.telemetry.totalRequests}</div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">4xx / 429 / 5xx</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">
              {status.telemetry.clientErrors} / {status.telemetry.rateLimited} / {status.telemetry.serverErrors}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Avg latency</div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#F8FAFC]">{status.telemetry.avgLatencyMs} ms</div>
          </div>
        </div>
      )}

      {/* Multi-Provider Parity Playground & Quick Contract Probes */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded bg-[#0B0E14] p-1" role="tablist" aria-label="API Provider Parity">
            {PROVIDER_SPECS.map((spec) => (
              <button
                key={spec.id}
                type="button"
                role="tab"
                aria-selected={activeProvider === spec.id}
                onClick={() => setActiveProvider(spec.id)}
                className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium ${
                  activeProvider === spec.id ? 'bg-[#181F2C] text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {spec.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {['/api/health', '/v1/models', '/api/openapi.json'].map((ep) => (
              <button
                key={ep}
                type="button"
                disabled={probing !== null}
                onClick={() => void handleProbeGet(ep)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 font-mono text-[11px] text-[#CBD5E1] hover:border-[#38BDF8]/60 hover:text-[#F8FAFC] disabled:opacity-50"
              >
                <Play className="h-3 w-3 text-[#38BDF8]" />
                <span>{probing === ep ? 'Probing…' : `GET ${ep}`}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded border border-[rgba(148,163,184,0.14)] bg-[#0B0E14] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[#7DD3FC]">
              {selectedSpec.method} {selectedSpec.path}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCurl()}
                className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2.5 py-1 text-[11px] text-[#CBD5E1] hover:bg-[#181F2C]"
              >
                {copiedCurl ? <Check className="h-3 w-3 text-[#4ADE80]" /> : <Copy className="h-3 w-3" />}
                <span>{copiedCurl ? 'Copied' : 'Copy curl'}</span>
              </button>
              <button
                type="button"
                disabled={probing !== null}
                onClick={() => void handleRunParityTest()}
                className="inline-flex items-center gap-1.5 rounded bg-[#38BDF8] px-3 py-1 text-[11px] font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                <span>{probing === selectedSpec.path ? 'Calling…' : 'Send Test'}</span>
              </button>
            </div>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-[#94A3B8]">
            {curlSnippet}
          </pre>
        </div>

        {probe && (
          <div className="rounded border border-[rgba(148,163,184,0.14)] bg-[#0B0E14] p-3">
            <div className="mb-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#94A3B8]">
              <span className="text-[#F8FAFC]">{probe.endpoint}</span>
              <span className={statusColor(probe.status)}>HTTP {probe.status}</span>
              <span className="tabular-nums">{probe.latencyMs} ms</span>
              <span>id: {probe.requestId}</span>
            </div>
            <pre className="max-h-[240px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
              {probe.body}
            </pre>
          </div>
        )}
      </div>

      {/* Live Request Telemetry Table */}
      <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead>
            <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
              <th className="px-4 py-2.5 font-medium">Seq</th>
              <th className="px-4 py-2.5 font-medium">Request ID</th>
              <th className="px-4 py-2.5 font-medium">Method</th>
              <th className="px-4 py-2.5 font-medium">Route</th>
              <th className="px-4 py-2.5 text-right font-medium">Status</th>
              <th className="px-4 py-2.5 text-right font-medium">Latency</th>
            </tr>
          </thead>
          <tbody>
            {!status || status.telemetry.recent.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-5 text-center text-[#94A3B8]">
                  No recorded API calls yet.
                </td>
              </tr>
            ) : (
              status.telemetry.recent.slice(0, 12).map((row) => (
                <tr key={row.seq} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                  <td className="px-4 py-2 font-mono tabular-nums text-[#64748B]">#{row.seq}</td>
                  <td className="px-4 py-2 font-mono text-[#94A3B8]">{row.requestId}</td>
                  <td className="px-4 py-2 font-mono text-[#CBD5E1]">{row.method}</td>
                  <td className="px-4 py-2 font-mono text-[#F8FAFC]">{row.route}</td>
                  <td className={`px-4 py-2 text-right font-mono tabular-nums font-medium ${statusColor(row.status)}`}>
                    {row.status}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-[#94A3B8]">{row.durationMs} ms</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
