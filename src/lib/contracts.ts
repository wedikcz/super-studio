/**
 * TypeScript mirrors of Phase 1 `shared/schemas.py` contracts.
 * Defensive-only boundary: offensive exploitation, active target recon,
 * and binary hooking tool interfaces are intentionally excluded.
 */

export const SCHEMA_VERSION = '1.0.0';

export type HardwareTier =
  | 'tier0_vps_micro'
  | 'tier1_vps_cpu_std'
  | 'tier2_gpu_8_12gb'
  | 'tier3_gpu_16_24gb'
  | 'tier4_gpu_32_48gb'
  | 'tier5_cluster_dual_gpu';

export type CpuArch = 'x86_64' | 'arm64';
export type GpuVendor = 'none' | 'nvidia' | 'amd_rocm' | 'apple_metal';
export type InferenceBackend = 'llama_cpp_cpu' | 'ollama' | 'vllm' | 'sglang' | 'tei' | 'fastembed';
export type QuantFormat = 'Q4_K_M' | 'Q5_K_M' | 'Q8_0' | 'AWQ_INT4' | 'FP8' | 'BF16' | 'FP16' | 'ONNX_INT8';
export type ClientClass = 'desktop' | 'tablet' | 'mobile' | 'cli_api';
export type BandwidthClass = 'offline' | 'constrained' | 'moderate' | 'high';
export type CircuitState = 'closed' | 'open' | 'half_open';

export type IntentType =
  | 'fast_chat'
  | 'deep_thinking'
  | 'deep_research'
  | 'notebooklm_podcast'
  | 'code_canvas'
  | 'web_desktop_lam'
  | 'defensive_audit'
  | 'media_image'
  | 'media_video'
  | 'media_audio'
  | 'memory_manage'
  | 'system_ops';

export type WorkerRole =
  | 'llm_fast'
  | 'llm_reasoning'
  | 'llm_vision'
  | 'embeddings'
  | 'reranker'
  | 'graphrag'
  | 'memory'
  | 'code_sandbox'
  | 'lam_browser'
  | 'defensive_audit'
  | 'media_comfyui'
  | 'tts_kokoro'
  | 'tts_f5'
  | 'stt_whisper'
  | 'backup_daemon'
  | 'mcp_hub';

export type ArtifactKind =
  | 'html'
  | 'react_tsx'
  | 'tailwind_html'
  | 'mermaid'
  | 'python_matplotlib'
  | 'markdown'
  | 'diff_patch'
  | 'json_schema'
  | 'sql';

export type AuditSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export type AuditToolName =
  | 'semgrep'
  | 'bandit'
  | 'ruff_sec'
  | 'pip_audit'
  | 'trivy_config'
  | 'sbom_cyclonedx'
  | 'yara_triage';

export type ApprovalRiskLevel = 'low' | 'medium' | 'high' | 'destructive';

export interface HardwareProbeInput {
  hostname: string;
  cpuArch: CpuArch;
  cpuCoresPhysical: number;
  cpuCoresLogical: number;
  ramTotalMb: number;
  diskFreeGb: number;
  gpuVendor: GpuVendor;
  gpuCount: number;
  gpuVramPerCardMb: number;
  tailscaleGpuUrl?: string;
  tailscaleWorkerVramMb?: number;
}

export interface TierProfileSpec {
  tier: HardwareTier;
  label: string;
  primaryBackend: InferenceBackend;
  primaryModel: string;
  reasoningModel: string;
  visionModel: string;
  embedderModel: string;
  rerankerModel: string;
  quantization: QuantFormat;
  enabledComposeProfiles: string[];
  maxContextTokens: number;
  maxConcurrentLlmJobs: number;
  totDefaultBranches: number;
  totDefaultDepth: number;
  mediaImageEnabled: boolean;
  mediaVideoEnabled: boolean;
  mediaSummary: string;
  idleUnloadSeconds: number;
  vramWeightsGb: number;
  vramKvGb: number;
  headroomReserveGb: number;
  hybridSplitMode: boolean;
}

export interface ClientTelemetryInput {
  userAgent: string;
  secChUaMobile: boolean | null;
  viewportWidthPx: number;
  viewportHeightPx: number;
  saveData: boolean;
  effectiveConnectionType: 'slow-2g' | '2g' | '3g' | '4g' | 'unknown';
  touchCapable: boolean;
  overrideClass?: ClientClass | null;
}

export interface MediaTranscodePolicy {
  imageFormat: 'webp' | 'avif' | 'png' | 'jpeg';
  imageMaxWidthPx: number;
  imageQuality: number;
  videoMaxHeightPx: number;
  videoCrf: number;
  videoMaxBitrateKbps: number;
  audioBitrateKbps: number;
}

export interface ClientAdaptationPolicy {
  clientClass: ClientClass;
  bandwidthClass: BandwidthClass;
  layoutMode: 'split_screen' | 'tabbed_compact' | 'single_column_touch' | 'headless_json';
  enableLiveCanvas: boolean;
  enableVncStream: boolean;
  enableControlPanelFull: boolean;
  autoVoiceSummary: boolean;
  maxSseChunkBytes: number;
  maxInlineArtifacts: number;
  media: MediaTranscodePolicy;
}

export interface IntentClassification {
  primaryIntent: IntentType;
  confidence: number;
  requiresGpuWorker: boolean;
  requiresApproval: boolean;
  complexityScore: number;
  suggestedModelAlias: string;
  primaryWorker: WorkerRole;
  fallbackBehavior: string;
  rationale: string;
}

export interface CircuitBreakerRecord {
  worker: WorkerRole;
  nodeLocation: 'vps_local' | 'tailscale_gpu' | 'sandbox_isolated';
  endpointUrl: string;
  state: CircuitState;
  consecutiveFailures: number;
  failureThreshold: number;
  resetTimeoutSeconds: number;
  lastError: string | null;
  latencyMs: number | null;
  queueDepth: number;
  lastStateChangeAt: string;
}

export interface ApprovalItem {
  id: string;
  riskLevel: ApprovalRiskLevel;
  proposedAction: string;
  affectedResources: string[];
  backupSnapshotReady: boolean;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  decidedAt?: string;
}

export interface DefensiveFinding {
  id: string;
  tool: AuditToolName;
  severity: AuditSeverity;
  ruleId: string;
  title: string;
  filePath: string;
  lineNumber: number | null;
  cweId: string | null;
  remediation: string;
}

export interface MemoryBlock {
  id: string;
  workspaceId: string;
  label: string;
  tier: 'core_persona' | 'core_project' | 'archival_episodic';
  content: string;
  readOnly: boolean;
  updatedAt: string;
}

export interface DiffHunk {
  hunkHeader: string;
  startLineOld: number;
  oldLines: string[];
  newLines: string[];
  description: string;
}

export interface ArtifactRevision {
  revision: number;
  content: string;
  sha256: string;
  summary: string;
  appliedHunksCount: number;
  createdAt: string;
}

export interface ArtifactDoc {
  id: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  currentRevision: number;
  revisions: ArtifactRevision[];
  updatedAt: string;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thoughtSummary?: string;
  thinkingLevel?: 'high' | 'low';
  modelUsed?: string;
  intent?: IntentClassification;
  error?: string;
  linkedArtifactId?: string;
  createdAt: string;
}

export type BlueprintPhase = 1 | 2 | 3 | 4 | 5 | 6;

export interface BlueprintFile {
  path: string;
  phase: BlueprintPhase;
  language: string;
  summary: string;
  content: string;
}
