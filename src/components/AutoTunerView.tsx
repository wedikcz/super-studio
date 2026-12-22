import { useState, useMemo } from 'react';
import { Copy, Check, Download } from 'lucide-react';
import type { ClientClass, HardwareProbeInput } from '../lib/contracts';
import { generateComposeOverride, generateEnvFile, resolveTierFromHardware } from '../lib/autoProfiler';
import { computeAdaptationPolicy } from '../lib/deviceAdapter';
import { VmInfraProvisionerPanel } from './VmInfraProvisionerPanel';

interface AutoTunerViewProps {
  probe: HardwareProbeInput;
  setProbe: React.Dispatch<React.SetStateAction<HardwareProbeInput>>;
  simulatedClient: ClientClass | 'auto';
  setSimulatedClient: (cls: ClientClass | 'auto') => void;
  realViewportWidth: number;
}

const HARDWARE_PRESETS: Array<{ label: string; config: HardwareProbeInput }> = [
  {
    label: 'Free-Tier VPS (2 vCPU · 6 GB)',
    config: {
      hostname: 'vps-micro-arm',
      cpuArch: 'arm64',
      cpuCoresPhysical: 2,
      cpuCoresLogical: 2,
      ramTotalMb: 6144,
      diskFreeGb: 45,
      gpuVendor: 'none',
      gpuCount: 0,
      gpuVramPerCardMb: 0,
    },
  },
  {
    label: 'Hybrid Split (VPS + Tailscale 24G)',
    config: {
      hostname: 'vps-control-plane',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 4,
      cpuCoresLogical: 4,
      ramTotalMb: 16384,
      diskFreeGb: 160,
      gpuVendor: 'none',
      gpuCount: 0,
      gpuVramPerCardMb: 0,
      tailscaleGpuUrl: 'http://100.64.0.42:8000',
      tailscaleWorkerVramMb: 24576,
    },
  },
  {
    label: 'Workstation RTX 4090 (24 GB)',
    config: {
      hostname: 'studio-node-01',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 16,
      cpuCoresLogical: 32,
      ramTotalMb: 65536,
      diskFreeGb: 900,
      gpuVendor: 'nvidia',
      gpuCount: 1,
      gpuVramPerCardMb: 24576,
    },
  },
  {
    label: 'Dual GPU Cluster (96 GB)',
    config: {
      hostname: 'cluster-rack-a',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 32,
      cpuCoresLogical: 64,
      ramTotalMb: 131072,
      diskFreeGb: 2400,
      gpuVendor: 'nvidia',
      gpuCount: 2,
      gpuVramPerCardMb: 49152,
    },
  },
];

export function AutoTunerView({
  probe,
  setProbe,
  simulatedClient,
  setSimulatedClient,
  realViewportWidth,
}: AutoTunerViewProps) {
  const [outputTab, setOutputTab] = useState<'env' | 'compose'>('env');
  const [saveData, setSaveData] = useState(false);
  const [copied, setCopied] = useState(false);

  const profile = useMemo(() => resolveTierFromHardware(probe), [probe]);
  const envText = useMemo(() => generateEnvFile(probe, profile), [probe, profile]);
  const composeText = useMemo(() => generateComposeOverride(probe, profile), [probe, profile]);

  const devicePolicy = useMemo(
    () =>
      computeAdaptationPolicy({
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        secChUaMobile: simulatedClient === 'mobile' ? true : simulatedClient === 'desktop' ? false : null,
        viewportWidthPx: simulatedClient === 'mobile' ? 390 : simulatedClient === 'tablet' ? 768 : realViewportWidth,
        viewportHeightPx: simulatedClient === 'mobile' ? 844 : 900,
        saveData,
        effectiveConnectionType: saveData ? '2g' : '4g',
        touchCapable: simulatedClient === 'mobile' || simulatedClient === 'tablet',
        overrideClass: simulatedClient === 'auto' ? null : simulatedClient,
      }),
    [simulatedClient, realViewportWidth, saveData]
  );

  const activeText = outputTab === 'env' ? envText : composeText;
  const activeFilename = outputTab === 'env' ? '.env' : 'docker-compose.override.yml';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([activeText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFilename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalBudgetGb = Math.max(1, profile.vramWeightsGb + profile.vramKvGb + profile.headroomReserveGb);

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-4 py-6 sm:px-6">
      <div className="border-b border-[rgba(148,163,184,0.14)] pb-5">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
          Hardware Auto-Profiler &amp; Device Adapter
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm text-[#94A3B8]">
          Simulate CPU/RAM/GPU VRAM or hybrid Tailscale worker topology to inspect tier routing, KV-cache headroom, and generated deployment configs.
        </p>
      </div>

      {/* Presets */}
      <div className="flex flex-wrap items-center gap-2">
        {HARDWARE_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => setProbe(preset.config)}
            className={`whitespace-nowrap rounded-md border px-3 py-2 text-xs font-medium ${
              probe.hostname === preset.config.hostname && probe.gpuVendor === preset.config.gpuVendor
                ? 'border-[#38BDF8] bg-[#38BDF8]/12 text-[#7DD3FC]'
                : 'border-[rgba(148,163,184,0.18)] bg-[#121721] text-[#CBD5E1] hover:border-[rgba(148,163,184,0.34)]'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Two-column Controls + Tier Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="flex flex-col gap-4 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-5 lg:col-span-5">
          <h2 className="font-display text-base font-semibold text-[#F8FAFC]">Host probe parameters</h2>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <label className="flex flex-col gap-1.5 text-[#94A3B8]">
              <span>CPU Architecture</span>
              <select
                value={probe.cpuArch}
                onChange={(e) => setProbe((p) => ({ ...p, cpuArch: e.target.value as 'x86_64' | 'arm64' }))}
                className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-[#F8FAFC]"
              >
                <option value="x86_64">x86_64</option>
                <option value="arm64">arm64</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-[#94A3B8]">
              <span>Local GPU Vendor</span>
              <select
                value={probe.gpuVendor}
                onChange={(e) => {
                  const vendor = e.target.value as HardwareProbeInput['gpuVendor'];
                  setProbe((p) => ({
                    ...p,
                    gpuVendor: vendor,
                    gpuCount: vendor === 'none' ? 0 : Math.max(1, p.gpuCount),
                    gpuVramPerCardMb: vendor === 'none' ? 0 : Math.max(12288, p.gpuVramPerCardMb),
                  }));
                }}
                className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-[#F8FAFC]"
              >
                <option value="none">None (CPU VPS)</option>
                <option value="nvidia">NVIDIA CUDA</option>
                <option value="amd_rocm">AMD ROCm</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1.5 text-xs text-[#94A3B8]">
            <div className="flex justify-between">
              <span>System RAM</span>
              <span className="font-mono tabular-nums text-[#F8FAFC]">{Math.round(probe.ramTotalMb / 1024)} GB</span>
            </div>
            <input
              type="range"
              min={4}
              max={128}
              step={2}
              value={Math.round(probe.ramTotalMb / 1024)}
              onChange={(e) => setProbe((p) => ({ ...p, ramTotalMb: Number(e.target.value) * 1024 }))}
              className="accent-[#38BDF8]"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs text-[#94A3B8]">
            <div className="flex justify-between">
              <span>Logical CPU Cores</span>
              <span className="font-mono tabular-nums text-[#F8FAFC]">{probe.cpuCoresLogical} cores</span>
            </div>
            <input
              type="range"
              min={2}
              max={64}
              step={2}
              value={probe.cpuCoresLogical}
              onChange={(e) =>
                setProbe((p) => ({
                  ...p,
                  cpuCoresLogical: Number(e.target.value),
                  cpuCoresPhysical: Math.max(1, Math.floor(Number(e.target.value) / 2)),
                }))
              }
              className="accent-[#38BDF8]"
            />
          </label>

          {probe.gpuVendor !== 'none' ? (
            <label className="flex flex-col gap-1.5 text-xs text-[#94A3B8]">
              <div className="flex justify-between">
                <span>Local GPU VRAM ({probe.gpuCount}× card)</span>
                <span className="font-mono tabular-nums text-[#F8FAFC]">
                  {Math.round((probe.gpuCount * probe.gpuVramPerCardMb) / 1024)} GB
                </span>
              </div>
              <input
                type="range"
                min={8}
                max={96}
                step={4}
                value={Math.round(probe.gpuVramPerCardMb / 1024)}
                onChange={(e) => setProbe((p) => ({ ...p, gpuVramPerCardMb: Number(e.target.value) * 1024 }))}
                className="accent-[#38BDF8]"
              />
            </label>
          ) : (
            <label className="flex flex-col gap-1.5 text-xs text-[#94A3B8]">
              <div className="flex justify-between">
                <span>Tailscale GPU Worker VRAM (0 = standalone CPU)</span>
                <span className="font-mono tabular-nums text-[#F8FAFC]">
                  {Math.round((probe.tailscaleWorkerVramMb ?? 0) / 1024)} GB
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={48}
                step={8}
                value={Math.round((probe.tailscaleWorkerVramMb ?? 0) / 1024)}
                onChange={(e) => {
                  const gb = Number(e.target.value);
                  setProbe((p) => ({
                    ...p,
                    tailscaleWorkerVramMb: gb * 1024,
                    tailscaleGpuUrl: gb > 0 ? p.tailscaleGpuUrl || 'http://100.64.0.42:8000' : '',
                  }));
                }}
                className="accent-[#38BDF8]"
              />
            </label>
          )}
        </section>

        <section className="flex flex-col justify-between gap-5 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-5 lg:col-span-7">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">{profile.label}</h2>
              <span className="font-mono text-xs text-[#7DD3FC]">
                {profile.hybridSplitMode ? 'hybrid_split_mode: true' : 'single_node'}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">{profile.mediaSummary}</p>

            <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[rgba(148,163,184,0.14)] pt-4 text-xs sm:grid-cols-3">
              <div>
                <div className="text-[#64748B]">Backend</div>
                <div className="mt-1 font-mono text-[#F8FAFC]">{profile.primaryBackend}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Primary model</div>
                <div className="mt-1 font-mono text-[#F8FAFC]">{profile.primaryModel}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Quantization</div>
                <div className="mt-1 font-mono text-[#F8FAFC]">{profile.quantization}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Context · concurrency</div>
                <div className="mt-1 font-mono tabular-nums text-[#F8FAFC]">
                  {profile.maxContextTokens.toLocaleString()} tok · {profile.maxConcurrentLlmJobs}×
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">ToT reasoning budget</div>
                <div className="mt-1 font-mono tabular-nums text-[#F8FAFC]">
                  {profile.totDefaultBranches} branches · depth {profile.totDefaultDepth}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Idle unload</div>
                <div className="mt-1 font-mono tabular-nums text-[#F8FAFC]">{profile.idleUnloadSeconds}s</div>
              </div>
            </div>
          </div>

          {/* Memory Sizing Bar */}
          <div className="border-t border-[rgba(148,163,184,0.14)] pt-4">
            <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs text-[#94A3B8]">
              <span>Estimated memory footprint</span>
              <span className="font-mono tabular-nums text-[#E2E8F0]">
                Weights {profile.vramWeightsGb} GB · KV {profile.vramKvGb} GB · Headroom {profile.headroomReserveGb} GB
              </span>
            </div>
            <div className="flex h-3 w-full overflow-hidden rounded bg-[#0B0E14]">
              <div
                style={{ width: `${(profile.vramWeightsGb / totalBudgetGb) * 100}%` }}
                className="bg-[#38BDF8]"
                title="Model weights"
              />
              <div
                style={{ width: `${(profile.vramKvGb / totalBudgetGb) * 100}%` }}
                className="bg-[#D97706]"
                title="KV Cache"
              />
              <div
                style={{ width: `${(profile.headroomReserveGb / totalBudgetGb) * 100}%` }}
                className="bg-[#16A34A]"
                title="Reserved headroom"
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-4 text-[11px] text-[#94A3B8]">
              <span>Profiles: {profile.enabledComposeProfiles.join(' · ')}</span>
            </div>
          </div>
        </section>
      </div>

      {/* Generated Config Viewer */}
      <section className="overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5">
          <div className="flex items-center gap-1 rounded bg-[#0B0E14] p-1">
            <button
              type="button"
              onClick={() => setOutputTab('env')}
              className={`rounded px-3 py-1 text-xs font-medium ${
                outputTab === 'env' ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8]'
              }`}
            >
              .env
            </button>
            <button
              type="button"
              onClick={() => setOutputTab('compose')}
              className={`rounded px-3 py-1 text-xs font-medium ${
                outputTab === 'compose' ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8]'
              }`}
            >
              docker-compose.override.yml
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] px-3 py-1 text-xs text-[#E2E8F0] hover:bg-[#181F2C]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#16A34A]" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded bg-[#38BDF8] px-3 py-1 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download</span>
            </button>
          </div>
        </div>
        <pre className="max-h-72 overflow-auto bg-[#0B0E14] p-4 font-mono text-xs leading-relaxed text-[#CBD5E1]">
          {activeText}
        </pre>
      </section>

      {/* Client Device Telemetry Adapter */}
      <section className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-5">
        <div className="flex flex-col justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-4 md:flex-row md:items-center">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F8FAFC]">Client Device Telemetry Adapter</h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Inspect how Client Hints and viewport telemetry adapt layout, Canvas previews, voice summaries, and FFmpeg transcoding.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded bg-[#0B0E14] p-1">
              {(['auto', 'desktop', 'tablet', 'mobile', 'cli_api'] as const).map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setSimulatedClient(cls)}
                  className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium ${
                    simulatedClient === cls ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {cls}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSaveData((v) => !v)}
              className={`whitespace-nowrap rounded border px-3 py-1.5 text-xs font-medium ${
                saveData
                  ? 'border-[#D97706] bg-[#D97706]/15 text-[#FCD34D]'
                  : 'border-[rgba(148,163,184,0.2)] text-[#CBD5E1]'
              }`}
            >
              Save-Data: {saveData ? 'On' : 'Off'}
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div>
            <div className="text-[#64748B]">Resolved class · layout</div>
            <div className="mt-1 font-mono text-[#F8FAFC]">
              {devicePolicy.clientClass} · {devicePolicy.layoutMode}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Live Canvas · VNC</div>
            <div className="mt-1 font-mono text-[#F8FAFC]">
              {devicePolicy.enableLiveCanvas ? 'enabled' : 'deferred'} · {devicePolicy.enableVncStream ? 'enabled' : 'thumbs'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Image / video target</div>
            <div className="mt-1 font-mono tabular-nums text-[#F8FAFC]">
              {devicePolicy.media.imageFormat} ≤{devicePolicy.media.imageMaxWidthPx}px · {devicePolicy.media.videoMaxHeightPx}p
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Voice summary · SSE chunk</div>
            <div className="mt-1 font-mono tabular-nums text-[#F8FAFC]">
              {devicePolicy.autoVoiceSummary ? 'auto ≤45s' : 'on demand'} · {devicePolicy.maxSseChunkBytes} B
            </div>
          </div>
        </div>
      </section>

      {/* Complete VM & AI Product Infrastructure Generator */}
      <VmInfraProvisionerPanel probe={probe} />
    </div>
  );
}
