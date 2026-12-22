import { useCallback, useEffect, useState } from 'react';
import { Server, Cpu, ShieldCheck, Download, Copy, Check, RefreshCw, AlertCircle } from 'lucide-react';
import type { HardwareProbeInput } from '../lib/contracts';
import type {
  AiEngineMode,
  CloudProviderId,
  InfraBundleResult,
  InfraTopology,
} from '../lib/vmInfraGenerator';

interface VmInfraProvisionerPanelProps {
  probe: HardwareProbeInput;
}

const PROVIDER_OPTIONS: Array<{ id: CloudProviderId; label: string }> = [
  { id: 'hetzner_vm', label: 'Hetzner Cloud VM' },
  { id: 'aws_ec2', label: 'AWS EC2 + VPC' },
  { id: 'gcp_gce', label: 'GCP Compute Engine' },
  { id: 'bare_metal_kvm', label: 'Bare-Metal KVM / Proxmox' },
];

const TOPOLOGY_OPTIONS: Array<{ id: InfraTopology; label: string }> = [
  { id: 'hybrid_tailscale_split', label: 'Hybrid VPS + Tailscale GPU VM' },
  { id: 'single_vm', label: 'Single All-in-One VM' },
  { id: 'ha_multi_vm', label: 'HA Multi-VM Product Cluster' },
];

const AI_ENGINE_OPTIONS: Array<{ id: AiEngineMode; label: string }> = [
  { id: 'vllm_fp8_awq', label: 'vLLM + TEI BGE-M3 (FP8/AWQ)' },
  { id: 'ollama_gguf', label: 'Ollama GGUF Local Engine' },
  { id: 'gemini_hybrid', label: 'Cloud Gemini + Local Fallback' },
];

export function VmInfraProvisionerPanel({ probe }: VmInfraProvisionerPanelProps) {
  const [provider, setProvider] = useState<CloudProviderId>('hetzner_vm');
  const [topology, setTopology] = useState<InfraTopology>('hybrid_tailscale_split');
  const [aiEngine, setAiEngine] = useState<AiEngineMode>('vllm_fp8_awq');
  const [domain, setDomain] = useState('studio.example.com');

  const [bundle, setBundle] = useState<InfraBundleResult | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string>('infra/docker-compose.prod.yml');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchBlueprint = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/infra/blueprint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, topology, aiEngine, domain, probe }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        bundle?: InfraBundleResult;
        error?: { message?: string } | string;
      };
      if (!resp.ok || !data.ok || !data.bundle) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || `Failed to synthesize infrastructure (${resp.status}).`;
        setError(msg);
        return;
      }
      setBundle(data.bundle);
      if (!data.bundle.files.some((f) => f.path === activeFilePath)) {
        setActiveFilePath(data.bundle.files[0]?.path ?? 'infra/docker-compose.prod.yml');
      }
    } catch {
      setError('Network error calling POST /api/infra/blueprint.');
    } finally {
      setLoading(false);
    }
  }, [provider, topology, aiEngine, domain, probe, activeFilePath]);

  useEffect(() => {
    void fetchBlueprint();
  }, [fetchBlueprint]);

  const activeFile = bundle?.files.find((f) => f.path === activeFilePath) ?? bundle?.files[0] ?? null;

  const handleCopyFile = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore restricted clipboard context
    }
  };

  const handleDownloadSingle = () => {
    if (!activeFile) return;
    const filename = activeFile.path.split('/').pop() || 'infra-config.txt';
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportFullBundle = async () => {
    setExporting(true);
    setError(null);
    try {
      const resp = await fetch('/api/infra/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, topology, aiEngine, domain, probe }),
      });
      const text = await resp.text();
      if (!resp.ok) {
        setError(`Bundle export failed (${resp.status}).`);
        return;
      }
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `frontier-vm-infra-${provider}-${topology}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Network error exporting full infrastructure bundle.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className="flex flex-col gap-5 rounded-lg border border-[rgba(56,189,248,0.25)] bg-[#121721] p-5">
      <div className="flex flex-col justify-between gap-3 border-b border-[rgba(148,163,184,0.14)] pb-4 lg:flex-row lg:items-center">
        <div>
          <div className="flex items-start gap-2 sm:items-center">
            <Server className="mt-1 h-4 w-4 shrink-0 text-[#38BDF8] sm:mt-0" />
            <h2 className="font-display text-lg font-semibold leading-snug text-[#F8FAFC]">
              Complete VM &amp; AI Product Infrastructure Generator (<span className="break-all font-mono text-[#7DD3FC]">/api/infra/blueprint</span>)
            </h2>
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Synthesizes Terraform IaC, Cloud-init VM hardening, non-root Dockerfiles, Caddy TLS/SSE edge proxy, PostgreSQL+pgvector, Qdrant, Redis, vLLM/Ollama/TEI, and Prometheus monitoring.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchBlueprint()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs font-medium text-[#E2E8F0] hover:border-[#38BDF8]/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
            <span>Regenerate Stack</span>
          </button>
          <button
            type="button"
            disabled={exporting || !bundle}
            onClick={() => void handleExportFullBundle()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded bg-[#38BDF8] px-3.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>{exporting ? 'Exporting…' : 'Export Full IaC Bundle (.json)'}</span>
          </button>
        </div>
      </div>

      {/* Provisioning Selectors */}
      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1.5 text-[#94A3B8]">
          <span>Cloud / Hypervisor</span>
          <select
            aria-label="Cloud provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value as CloudProviderId)}
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-[#F8FAFC]"
          >
            {PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5 text-[#94A3B8]">
          <span>VM Network Topology</span>
          <select
            aria-label="VM topology"
            value={topology}
            onChange={(e) => setTopology(e.target.value as InfraTopology)}
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-[#F8FAFC]"
          >
            {TOPOLOGY_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5 text-[#94A3B8]">
          <span>AI Inference Backend</span>
          <select
            aria-label="AI inference backend"
            value={aiEngine}
            onChange={(e) => setAiEngine(e.target.value as AiEngineMode)}
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-[#F8FAFC]"
          >
            {AI_ENGINE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5 text-[#94A3B8]">
          <span>Production Domain (TLS)</span>
          <input
            type="text"
            aria-label="Production TLS domain"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="studio.example.com"
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 font-mono text-[#F8FAFC] placeholder-[#64748B]"
          />
        </label>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {bundle && (
        <>
          {/* Summary Strip + Node Cards */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] px-3 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 font-mono text-[#86EFAC]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                SAST Gate: {bundle.sastPassed ? 'PASSED' : 'REVIEW'} ({bundle.sastFindingsCount} findings)
              </span>
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                {bundle.nodes.length} VM node(s) · {bundle.files.length} IaC manifests
              </span>
            </div>
            <span className="font-mono tabular-nums text-[#7DD3FC]">
              Est. Infra: {bundle.estimatedMonthlyUsd === 0 ? 'Self-hosted ($0 cloud)' : `~$${bundle.estimatedMonthlyUsd}/mo`}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {bundle.nodes.map((node) => (
              <div
                key={node.role}
                className="flex flex-col justify-between gap-2 rounded border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] p-3 text-xs"
              >
                <div>
                  <div className="flex items-start gap-1.5 font-semibold text-[#F8FAFC]">
                    <Cpu className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                    <span>{node.role}</span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[#7DD3FC]">{node.instanceType}</div>
                </div>
                <div className="space-y-1 border-t border-[rgba(148,163,184,0.1)] pt-2 text-[11px] text-[#CBD5E1]">
                  <div className="font-mono tabular-nums">
                    {node.vcpu} vCPU · {node.ramGb} GB RAM · {node.nvmeGb} GB NVMe
                  </div>
                  <div className="text-[#94A3B8]">GPU: {node.gpuSpec}</div>
                  <div className="font-mono text-[10px] text-[#86EFAC]">{node.networkZone}</div>
                </div>
              </div>
            ))}
          </div>

          {/* Multi-file IaC Inspector */}
          <div className="overflow-hidden rounded-lg border border-[rgba(148,163,184,0.16)] bg-[#0B0E14]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(148,163,184,0.14)] bg-[#121721] px-3 py-2">
              <div className="flex flex-wrap gap-1">
                {bundle.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setActiveFilePath(f.path)}
                    className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                      activeFile?.path === f.path
                        ? 'bg-[#181F2C] text-[#7DD3FC]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyFile()}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2.5 text-[11px] text-[#E2E8F0] hover:bg-[#181F2C]"
                >
                  {copied ? <Check className="h-3 w-3 text-[#4ADE80]" /> : <Copy className="h-3 w-3" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSingle}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded border border-[#38BDF8]/40 px-2.5 text-[11px] text-[#7DD3FC] hover:bg-[#38BDF8]/10"
                >
                  <Download className="h-3 w-3" />
                  <span>Download File</span>
                </button>
              </div>
            </div>
            {activeFile && (
              <>
                <div className="border-b border-[rgba(148,163,184,0.1)] px-3 py-2 text-[11px] text-[#94A3B8]">
                  {activeFile.summary}
                </div>
                <pre className="max-h-80 overflow-auto p-4 font-mono text-xs leading-relaxed text-[#CBD5E1]">
                  {activeFile.content}
                </pre>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
