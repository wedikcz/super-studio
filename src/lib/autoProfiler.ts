import type { HardwareProbeInput, HardwareTier, TierProfileSpec } from './contracts';

const BYTES_PER_PARAM_BY_QUANT: Record<string, number> = {
  Q4_K_M: 0.58,
  AWQ_INT4: 0.58,
  FP8: 1.0,
  BF16: 2.0,
};

/**
 * Phase 1 VRAM weight estimate:
 * VRAM_weights ≈ Params_B * b_eff * 1.2 (GB, overhead for activations & fragmentation)
 */
export function estimateWeightsVramGb(paramsBillions: number, quant: string): number {
  const bEff = BYTES_PER_PARAM_BY_QUANT[quant] ?? 0.58;
  return Number((paramsBillions * bEff * 1.2).toFixed(2));
}

/**
 * Phase 1 KV-cache sizing formula (returns GB):
 * VRAM_KV_MB ≈ (2 * L * H_kv * d_h * C_ctx * S_bytes * N_conc) / 1024^2
 */
export function estimateKvCacheGb(
  layers: number,
  kvHeads: number,
  headDim: number,
  contextTokens: number,
  bytesPerElem: number,
  concurrency: number
): number {
  const mb = (2 * layers * kvHeads * headDim * contextTokens * bytesPerElem * concurrency) / (1024 * 1024);
  return Number((mb / 1024).toFixed(2));
}

export function resolveTierFromHardware(input: HardwareProbeInput): TierProfileSpec {
  const localGpuVramMb = input.gpuVendor === 'none' ? 0 : Math.max(0, input.gpuCount * input.gpuVramPerCardMb);
  const remoteVramMb = input.tailscaleGpuUrl && (input.tailscaleWorkerVramMb ?? 0) > 0 ? (input.tailscaleWorkerVramMb ?? 0) : 0;
  const hybridSplitMode = localGpuVramMb < 8192 && remoteVramMb >= 8192 && Boolean(input.tailscaleGpuUrl);
  const effectiveVramMb = hybridSplitMode ? remoteVramMb : localGpuVramMb;
  const ramGb = input.ramTotalMb / 1024;

  let tier: HardwareTier;
  if (effectiveVramMb >= 65536) {
    tier = 'tier5_cluster_dual_gpu';
  } else if (effectiveVramMb >= 32768) {
    tier = 'tier4_gpu_32_48gb';
  } else if (effectiveVramMb >= 16384) {
    tier = 'tier3_gpu_16_24gb';
  } else if (effectiveVramMb >= 8192) {
    tier = 'tier2_gpu_8_12gb';
  } else if (ramGb >= 12 && input.cpuCoresLogical >= 4) {
    tier = 'tier1_vps_cpu_std';
  } else {
    tier = 'tier0_vps_micro';
  }

  const headroomReserveGb = effectiveVramMb > 0
    ? Number(Math.max(1.0, (effectiveVramMb / 1024) * 0.15).toFixed(2))
    : Number(Math.max(2.0, ramGb * 0.15).toFixed(2));

  switch (tier) {
    case 'tier0_vps_micro':
      return {
        tier,
        label: 'Tier 0 · VPS Micro (CPU)',
        primaryBackend: 'llama_cpp_cpu',
        primaryModel: 'Qwen/Qwen3-4B-GGUF',
        reasoningModel: 'Qwen/Qwen3-4B-GGUF (thinking on)',
        visionModel: 'Disabled (RAM constrained)',
        embedderModel: 'FastEmbed BAAI/bge-m3',
        rerankerModel: 'bge-reranker-v2-m3-int8',
        quantization: 'Q4_K_M',
        enabledComposeProfiles: ['core', 'rag', 'audio-cpu'],
        maxContextTokens: 8192,
        maxConcurrentLlmJobs: 1,
        totDefaultBranches: 2,
        totDefaultDepth: 1,
        mediaImageEnabled: false,
        mediaVideoEnabled: false,
        mediaSummary: 'Kokoro-82M CPU only; image/video queued until GPU node joins',
        idleUnloadSeconds: 180,
        vramWeightsGb: estimateWeightsVramGb(4, 'Q4_K_M'),
        vramKvGb: estimateKvCacheGb(36, 8, 128, 8192, 2, 1),
        headroomReserveGb,
        hybridSplitMode,
      };
    case 'tier1_vps_cpu_std':
      return {
        tier,
        label: 'Tier 1 · VPS CPU Standard',
        primaryBackend: 'ollama',
        primaryModel: 'Qwen/Qwen3-8B-GGUF',
        reasoningModel: 'Qwen/Qwen3-8B-GGUF (thinking on)',
        visionModel: 'Qwen3-VL-8B-Instruct-GGUF (on demand)',
        embedderModel: 'BAAI/bge-m3',
        rerankerModel: 'bge-reranker-v2-m3-int8',
        quantization: 'Q4_K_M',
        enabledComposeProfiles: ['core', 'rag', 'audio-cpu', 'audit', 'sandbox'],
        maxContextTokens: 16384,
        maxConcurrentLlmJobs: 1,
        totDefaultBranches: 2,
        totDefaultDepth: 2,
        mediaImageEnabled: false,
        mediaVideoEnabled: false,
        mediaSummary: 'Kokoro-82M + Faster-Whisper small; heavy media offloaded',
        idleUnloadSeconds: 300,
        vramWeightsGb: estimateWeightsVramGb(8, 'Q4_K_M'),
        vramKvGb: estimateKvCacheGb(36, 8, 128, 16384, 2, 1),
        headroomReserveGb,
        hybridSplitMode,
      };
    case 'tier2_gpu_8_12gb':
      return {
        tier,
        label: 'Tier 2 · Single GPU (8–12 GB)',
        primaryBackend: 'ollama',
        primaryModel: 'Qwen/Qwen3-8B-AWQ',
        reasoningModel: 'Qwen/Qwen3-8B-FP8 (thinking)',
        visionModel: 'Qwen3-VL-8B-Instruct (swapped)',
        embedderModel: 'TEI BAAI/bge-m3 (CPU offload)',
        rerankerModel: 'bge-reranker-v2-m3 (CPU offload)',
        quantization: 'AWQ_INT4',
        enabledComposeProfiles: ['core', 'rag', 'gpu-llm', 'media-lite', 'audio-gpu', 'audit', 'sandbox'],
        maxContextTokens: 16384,
        maxConcurrentLlmJobs: 2,
        totDefaultBranches: 3,
        totDefaultDepth: 2,
        mediaImageEnabled: true,
        mediaVideoEnabled: true,
        mediaSummary: 'FLUX.1-schnell + Wan2.1-T2V-1.3B (480p) + Kokoro-82M',
        idleUnloadSeconds: 300,
        vramWeightsGb: estimateWeightsVramGb(8, 'AWQ_INT4'),
        vramKvGb: estimateKvCacheGb(36, 8, 128, 16384, 1, 2),
        headroomReserveGb,
        hybridSplitMode,
      };
    case 'tier3_gpu_16_24gb':
      return {
        tier,
        label: 'Tier 3 · Workstation GPU (16–24 GB)',
        primaryBackend: 'vllm',
        primaryModel: 'Qwen/Qwen3-14B-AWQ',
        reasoningModel: 'Qwen/Qwen3-14B-AWQ (thinking)',
        visionModel: 'Qwen3-VL-8B-Instruct',
        embedderModel: 'TEI BAAI/bge-m3',
        rerankerModel: 'bge-reranker-v2-m3',
        quantization: 'AWQ_INT4',
        enabledComposeProfiles: ['core', 'rag', 'gpu-llm', 'media-full', 'audio-gpu', 'lam', 'audit', 'sandbox'],
        maxContextTokens: 32768,
        maxConcurrentLlmJobs: 3,
        totDefaultBranches: 3,
        totDefaultDepth: 3,
        mediaImageEnabled: true,
        mediaVideoEnabled: true,
        mediaSummary: 'FLUX.1-dev + Wan2.1-T2V-1.3B/14B + Kokoro-82M + F5-TTS',
        idleUnloadSeconds: 600,
        vramWeightsGb: estimateWeightsVramGb(14, 'AWQ_INT4'),
        vramKvGb: estimateKvCacheGb(40, 8, 128, 32768, 1, 3),
        headroomReserveGb,
        hybridSplitMode,
      };
    case 'tier4_gpu_32_48gb':
      return {
        tier,
        label: 'Tier 4 · Studio GPU (32–48 GB)',
        primaryBackend: 'vllm',
        primaryModel: 'Qwen/Qwen3-32B-AWQ',
        reasoningModel: 'Qwen/Qwen3-32B-FP8 (thinking)',
        visionModel: 'Qwen3-VL-8B-Instruct',
        embedderModel: 'TEI GPU BAAI/bge-m3',
        rerankerModel: 'bge-reranker-v2-m3',
        quantization: 'FP8',
        enabledComposeProfiles: ['core', 'rag', 'gpu-llm', 'media-full', 'audio-gpu', 'lam', 'audit', 'sandbox'],
        maxContextTokens: 65536,
        maxConcurrentLlmJobs: 4,
        totDefaultBranches: 4,
        totDefaultDepth: 3,
        mediaImageEnabled: true,
        mediaVideoEnabled: true,
        mediaSummary: 'FLUX.1-dev + Wan2.1-T2V-14B + Wan2.1-I2V-14B-720P + F5-TTS',
        idleUnloadSeconds: 900,
        vramWeightsGb: estimateWeightsVramGb(32, 'AWQ_INT4'),
        vramKvGb: estimateKvCacheGb(64, 8, 128, 65536, 1, 2),
        headroomReserveGb,
        hybridSplitMode,
      };
    case 'tier5_cluster_dual_gpu':
      return {
        tier,
        label: 'Tier 5 · Dual/Multi-GPU Cluster (64 GB+)',
        primaryBackend: 'vllm',
        primaryModel: 'Qwen/Qwen3-32B-FP8',
        reasoningModel: 'Qwen/Qwen3-30B-A3B-FP8 (dedicated replica)',
        visionModel: 'Qwen3-VL-8B-Instruct (dedicated replica)',
        embedderModel: 'TEI GPU BAAI/bge-m3 (HA)',
        rerankerModel: 'bge-reranker-v2-m3 (HA)',
        quantization: 'FP8',
        enabledComposeProfiles: ['core', 'rag', 'gpu-llm', 'media-full', 'audio-gpu', 'lam', 'audit', 'sandbox', 'ha'],
        maxContextTokens: 131072,
        maxConcurrentLlmJobs: 8,
        totDefaultBranches: 5,
        totDefaultDepth: 4,
        mediaImageEnabled: true,
        mediaVideoEnabled: true,
        mediaSummary: 'Dedicated ComfyUI + Audio worker GPUs with zero swapping',
        idleUnloadSeconds: 3600,
        vramWeightsGb: estimateWeightsVramGb(32, 'FP8'),
        vramKvGb: estimateKvCacheGb(64, 8, 128, 131072, 1, 4),
        headroomReserveGb,
        hybridSplitMode,
      };
  }
}

export function generateEnvFile(input: HardwareProbeInput, profile: TierProfileSpec): string {
  const lines = [
    '# Auto-generated by Frontier Super-Studio auto_profiler.py',
    `SCHEMA_VERSION=1.0.0`,
    `SUPERSTUDIO_HOSTNAME=${input.hostname}`,
    `SUPERSTUDIO_TIER=${profile.tier}`,
    `CPU_ARCH=${input.cpuArch}`,
    `HYBRID_SPLIT_MODE=${profile.hybridSplitMode ? 'true' : 'false'}`,
    `INFERENCE_BACKEND=${profile.primaryBackend}`,
    `PRIMARY_MODEL=${profile.primaryModel}`,
    `REASONING_MODEL=${profile.reasoningModel}`,
    `VISION_MODEL=${profile.visionModel}`,
    `QUANT_FORMAT=${profile.quantization}`,
    `MAX_CONTEXT_TOKENS=${profile.maxContextTokens}`,
    `MAX_CONCURRENT_LLM_JOBS=${profile.maxConcurrentLlmJobs}`,
    `TOT_DEFAULT_BRANCHES=${profile.totDefaultBranches}`,
    `TOT_DEFAULT_DEPTH=${profile.totDefaultDepth}`,
    `IDLE_UNLOAD_SECONDS=${profile.idleUnloadSeconds}`,
    `MEDIA_IMAGE_ENABLED=${profile.mediaImageEnabled ? 'true' : 'false'}`,
    `MEDIA_VIDEO_ENABLED=${profile.mediaVideoEnabled ? 'true' : 'false'}`,
    `COMPOSE_PROFILES=${profile.enabledComposeProfiles.join(',')}`,
    `EMBEDDER_MODEL=${profile.embedderModel}`,
    `RERANKER_MODEL=${profile.rerankerModel}`,
    `BACKUP_CRON="0 3 * * *"`,
    `TAILSCALE_GPU_WORKER_URL=${input.tailscaleGpuUrl ?? ''}`,
    `WORKER_SHARED_TOKEN=CHANGE_ME_GENERATE_32_BYTES_HEX`,
  ];
  return lines.join('\n');
}

export function generateComposeOverride(input: HardwareProbeInput, profile: TierProfileSpec): string {
  const gatewayMemMb = input.ramTotalMb < 8192 ? 768 : input.ramTotalMb < 16384 ? 1536 : 2048;
  const qdrantMemMb = input.ramTotalMb < 8192 ? 1024 : 2048;
  const gpuBlock =
    input.gpuVendor === 'nvidia' && !profile.hybridSplitMode
      ? [
          '    deploy:',
          '      resources:',
          '        reservations:',
          '          devices:',
          '            - driver: nvidia',
          `              count: ${Math.max(1, input.gpuCount)}`,
          '              capabilities: [gpu]',
        ].join('\n')
      : '    # CPU-only VPS or Tailscale hybrid offload (no local GPU reservation)';

  return [
    '# Auto-generated by Frontier Super-Studio auto_profiler.py',
    `# Active Tier: ${profile.tier} (${profile.label})`,
    'services:',
    '  gateway:',
    `    mem_limit: ${gatewayMemMb}m`,
    `    cpus: "${Math.min(4, Math.max(1, input.cpuCoresPhysical))}"`,
    '    environment:',
    `      - ACTIVE_TIER=${profile.tier}`,
    `      - MAX_CONTEXT_TOKENS=${profile.maxContextTokens}`,
    `      - HYBRID_SPLIT_MODE=${profile.hybridSplitMode ? 'true' : 'false'}`,
    '  qdrant:',
    `    mem_limit: ${qdrantMemMb}m`,
    '  llm-local:',
    `    profiles: [${profile.enabledComposeProfiles.includes('gpu-llm') ? '"gpu-llm"' : '"core"'}]`,
    '    environment:',
    `      - INFERENCE_BACKEND=${profile.primaryBackend}`,
    `      - PRIMARY_MODEL=${profile.primaryModel}`,
    `      - IDLE_UNLOAD_SECONDS=${profile.idleUnloadSeconds}`,
    gpuBlock,
    '  code-sandbox:',
    '    read_only: true',
    '    cap_drop: ["ALL"]',
    '    security_opt: ["no-new-privileges:true"]',
    '    pids_limit: 64',
    '    mem_limit: 1024m',
    '  defensive-audit:',
    '    read_only: true',
    '    cap_drop: ["ALL"]',
    '    security_opt: ["no-new-privileges:true"]',
    '    volumes:',
    '      - ./workspace:/workspace:ro',
  ].join('\n');
}
