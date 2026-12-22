import { useState, useEffect, useCallback } from 'react';
import { Blocks, Play, RefreshCw, Copy, Check, AlertCircle, Terminal } from 'lucide-react';
import {
  INITIAL_STUDIO_PLUGINS,
  MCP_SAMPLE_REQUESTS,
  buildMcpClientConfig,
  type McpToolSpec,
  type StudioPluginModule,
} from '../lib/mcpHub';

interface PluginsApiResponse {
  ok: boolean;
  plugins: StudioPluginModule[];
  activeTools: McpToolSpec[];
  mcpClientConfig?: Record<string, unknown>;
}

export function McpPluginsPanel() {
  const [plugins, setPlugins] = useState<StudioPluginModule[]>(INITIAL_STUDIO_PLUGINS);
  const [activeToolsCount, setActiveToolsCount] = useState<number>(11);
  const [mcpConfigJson, setMcpConfigJson] = useState<string>(() =>
    JSON.stringify(buildMcpClientConfig(typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'), null, 2)
  );
  const [showClientConfig, setShowClientConfig] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [loadingPlugins, setLoadingPlugins] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);

  const [selectedPresetIdx, setSelectedPresetIdx] = useState<number>(2);
  const [rpcBodyText, setRpcBodyText] = useState<string>(() =>
    JSON.stringify(MCP_SAMPLE_REQUESTS[2].payload, null, 2)
  );
  const [rpcRunning, setRpcRunning] = useState(false);
  const [rpcLatencyMs, setRpcLatencyMs] = useState<number | null>(null);
  const [rpcHasError, setRpcHasError] = useState<boolean>(false);
  const [rpcOutput, setRpcOutput] = useState<string>('');
  const [rpcError, setRpcError] = useState<string | null>(null);

  const fetchPlugins = useCallback(async () => {
    setLoadingPlugins(true);
    setPluginError(null);
    try {
      const resp = await fetch('/api/mcp/plugins');
      const data = (await resp.json()) as PluginsApiResponse;
      if (resp.ok && Array.isArray(data.plugins)) {
        setPlugins(data.plugins);
        setActiveToolsCount(Array.isArray(data.activeTools) ? data.activeTools.length : 0);
        if (data.mcpClientConfig) {
          setMcpConfigJson(JSON.stringify(data.mcpClientConfig, null, 2));
        }
      } else {
        setPluginError('Failed to load Studio plug-in registry.');
      }
    } catch {
      setPluginError('Unable to reach /api/mcp/plugins.');
    } finally {
      setLoadingPlugins(false);
    }
  }, []);

  useEffect(() => {
    void fetchPlugins();
  }, [fetchPlugins]);

  const handleTogglePlugin = async (plugin: StudioPluginModule) => {
    setTogglingId(plugin.id);
    setPluginError(null);
    try {
      const resp = await fetch('/api/mcp/plugins/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: plugin.id, enabled: !plugin.enabled }),
      });
      const data = (await resp.json()) as PluginsApiResponse & { error?: { message?: string } };
      if (!resp.ok || !Array.isArray(data.plugins)) {
        setPluginError(data.error?.message || 'Failed to update plugin module state.');
        return;
      }
      setPlugins(data.plugins);
      setActiveToolsCount(Array.isArray(data.activeTools) ? data.activeTools.length : 0);
    } catch {
      setPluginError('Network error while toggling plugin module.');
    } finally {
      setTogglingId(null);
    }
  };

  const handleSelectPreset = (idx: number) => {
    setSelectedPresetIdx(idx);
    setRpcBodyText(JSON.stringify(MCP_SAMPLE_REQUESTS[idx].payload, null, 2));
    setRpcError(null);
  };

  const handleSendMcpRequest = async () => {
    setRpcError(null);
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(rpcBodyText);
    } catch {
      setRpcError('MCP JSON-RPC payload contains invalid JSON syntax.');
      return;
    }

    setRpcRunning(true);
    const started = performance.now();
    try {
      const resp = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsedPayload),
      });
      const elapsed = Math.max(1, Math.round(performance.now() - started));
      const data = (await resp.json()) as {
        error?: unknown;
        result?: { isError?: boolean };
      };
      setRpcLatencyMs(elapsed);
      setRpcHasError(Boolean(data.error) || Boolean(data.result?.isError));
      setRpcOutput(JSON.stringify(data, null, 2));
    } catch {
      setRpcError('Network error invoking POST /api/mcp.');
    } finally {
      setRpcRunning(false);
    }
  };

  const handleCopyConfig = async () => {
    try {
      await navigator.clipboard.writeText(mcpConfigJson);
      setCopiedConfig(true);
      setTimeout(() => setCopiedConfig(false), 1800);
    } catch {
      setShowClientConfig(true);
    }
  };

  const enabledCount = plugins.filter((p) => p.enabled).length;

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-[rgba(148,163,184,0.16)] bg-[#121721] p-4">
      <div className="flex flex-col justify-between gap-3 border-b border-[rgba(148,163,184,0.12)] pb-3 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">
              Plug-in Modules &amp; All-MCP Hub (<span className="font-mono text-[#7DD3FC]">/api/mcp</span>)
            </h2>
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Modular tool gating across OSINT Wrappers, LightRAG, 2-Hop Deep Research, Multi-File Canvas, Parallel Sandbox, and SAST/LAM Sentinel via Model Context Protocol JSON-RPC 2.0.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="rounded border border-[rgba(56,189,248,0.3)] bg-[#0B0E14] px-2.5 py-1 font-mono text-[#7DD3FC]">
            {enabledCount}/{plugins.length} plug-ins · {activeToolsCount} MCP tools
          </span>
          <button
            type="button"
            onClick={() => void fetchPlugins()}
            disabled={loadingPlugins}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-[#38BDF8]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingPlugins ? 'animate-spin' : ''}`} />
            Sync
          </button>
          <button
            type="button"
            onClick={() => setShowClientConfig((v) => !v)}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#E2E8F0] hover:border-[#38BDF8]"
          >
            <Terminal className="h-3.5 w-3.5 text-[#38BDF8]" />
            {showClientConfig ? 'Hide mcpServers' : 'mcpServers Config'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyConfig()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#86EFAC] hover:border-[#16A34A]"
          >
            {copiedConfig ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedConfig ? 'Copied' : 'Copy Config'}
          </button>
        </div>
      </div>

      {pluginError && (
        <div className="flex items-center gap-2 rounded border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{pluginError}</span>
        </div>
      )}

      {showClientConfig && (
        <div className="rounded border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#94A3B8]">
            <span>Standard MCP Client Registration (Streamable HTTP)</span>
            <span className="font-mono text-[#7DD3FC]">POST /api/mcp</span>
          </div>
          <pre className="max-h-44 overflow-auto font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
            {mcpConfigJson}
          </pre>
        </div>
      )}

      {/* Plug-in Modules Grid */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {plugins.map((plugin) => (
          <div
            key={plugin.id}
            className={`flex flex-col justify-between gap-3 rounded border p-3 ${
              plugin.enabled
                ? 'border-[rgba(56,189,248,0.24)] bg-[#0B0E14]'
                : 'border-[rgba(148,163,184,0.14)] bg-[#0B0E14]/60 opacity-80'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-[#F8FAFC]">{plugin.name}</h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#64748B]">
                    <span>v{plugin.version}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#94A3B8]">{plugin.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#FCD34D]">Tier {plugin.tier}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={togglingId === plugin.id}
                  onClick={() => void handleTogglePlugin(plugin)}
                  aria-label={`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name}`}
                  className={`shrink-0 rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                    plugin.enabled
                      ? 'border-[#16A34A]/50 bg-[#16A34A]/15 text-[#86EFAC] hover:bg-[#16A34A]/25'
                      : 'border-[rgba(148,163,184,0.25)] bg-[#121721] text-[#94A3B8] hover:border-[#38BDF8] hover:text-[#F8FAFC]'
                  }`}
                >
                  {togglingId === plugin.id ? 'Updating…' : plugin.enabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">{plugin.description}</p>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-[rgba(148,163,184,0.1)] pt-2">
              <div className="flex flex-wrap gap-1.5">
                {plugin.mcpTools.map((tool) => (
                  <span
                    key={tool}
                    className="max-w-full break-all rounded border border-[rgba(56,189,248,0.22)] bg-[#121721] px-2 py-0.5 font-mono text-[11px] text-[#7DD3FC]"
                  >
                    {tool}
                  </span>
                ))}
              </div>
              {plugin.mcpResources.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {plugin.mcpResources.map((uri) => (
                    <span
                      key={uri}
                      className="max-w-full break-all rounded border border-[rgba(148,163,184,0.16)] bg-[#121721] px-2 py-0.5 font-mono text-[10px] text-[#94A3B8]"
                    >
                      {uri}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Interactive All-MCP JSON-RPC 2.0 Inspector */}
      <div className="flex flex-col gap-3 rounded border border-[rgba(148,163,184,0.14)] bg-[#0B0E14] p-3">
        <div className="flex flex-col justify-between gap-2 lg:flex-row lg:items-center">
          <span className="font-mono text-xs font-medium text-[#E2E8F0]">
            All-MCP JSON-RPC 2.0 Live Inspector
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {MCP_SAMPLE_REQUESTS.map((sample, idx) => (
              <button
                key={sample.label}
                type="button"
                onClick={() => handleSelectPreset(idx)}
                className={`rounded border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  selectedPresetIdx === idx
                    ? 'border-[#38BDF8] bg-[#181F2C] text-[#7DD3FC]'
                    : 'border-[rgba(148,163,184,0.18)] bg-[#121721] text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {sample.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col gap-2">
            <label htmlFor="mcp-rpc-payload" className="text-[11px] text-[#94A3B8]">
              JSON-RPC 2.0 Request Body
            </label>
            <textarea
              id="mcp-rpc-payload"
              aria-label="MCP JSON-RPC 2.0 payload"
              value={rpcBodyText}
              onChange={(e) => setRpcBodyText(e.target.value)}
              rows={9}
              className="w-full rounded border border-[rgba(148,163,184,0.2)] bg-[#121721] p-2.5 font-mono text-xs text-[#E2E8F0] focus:border-[#38BDF8] focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#64748B]">
                Disabled plug-ins enforce automatic <span className="font-mono">-32601</span> tool gating.
              </span>
              <button
                type="button"
                disabled={rpcRunning}
                onClick={() => void handleSendMcpRequest()}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded bg-[#38BDF8] px-3.5 py-1.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                {rpcRunning ? 'Sending…' : 'Send MCP Request'}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>JSON-RPC 2.0 Response</span>
              {rpcLatencyMs !== null && (
                <span className={`font-mono tabular-nums ${rpcHasError ? 'text-[#FCA5A5]' : 'text-[#86EFAC]'}`}>
                  {rpcHasError ? 'JSON-RPC ERROR' : 'JSON-RPC OK'} · {rpcLatencyMs} ms
                </span>
              )}
            </div>
            {rpcError ? (
              <div className="flex h-full min-h-[192px] items-start gap-2 rounded border border-[#DC2626]/40 bg-[#DC2626]/10 p-3 text-xs text-[#FCA5A5]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{rpcError}</span>
              </div>
            ) : (
              <pre
                aria-label="MCP JSON-RPC response output"
                className="h-full max-h-[252px] min-h-[192px] overflow-auto rounded border border-[rgba(148,163,184,0.16)] bg-[#121721] p-2.5 font-mono text-[11px] leading-relaxed text-[#CBD5E1]"
              >
                {rpcOutput || '// Select a preset and click "Send MCP Request" to invoke POST /api/mcp.'}
              </pre>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
