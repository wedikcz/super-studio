import type { ApprovalItem, ArtifactDoc, CircuitBreakerRecord, DefensiveFinding, MemoryBlock } from './contracts';

export const SEED_CIRCUIT_BREAKERS: CircuitBreakerRecord[] = [
  {
    worker: 'llm_fast',
    nodeLocation: 'vps_local',
    endpointUrl: 'http://litellm:4000/v1',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 30,
    lastError: null,
    latencyMs: 38,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'llm_reasoning',
    nodeLocation: 'tailscale_gpu',
    endpointUrl: 'http://100.64.0.42:8000/v1',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 60,
    lastError: null,
    latencyMs: 84,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'graphrag',
    nodeLocation: 'vps_local',
    endpointUrl: 'http://lightrag:9621',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 45,
    lastError: null,
    latencyMs: 52,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'media_comfyui',
    nodeLocation: 'tailscale_gpu',
    endpointUrl: 'http://100.64.0.42:8188',
    state: 'half_open',
    consecutiveFailures: 1,
    failureThreshold: 3,
    resetTimeoutSeconds: 60,
    lastError: 'GPU worker idle unload warmup pending',
    latencyMs: 192,
    queueDepth: 2,
    lastStateChangeAt: '2026-12-21T15:54:00.000Z',
  },
  {
    worker: 'tts_kokoro',
    nodeLocation: 'vps_local',
    endpointUrl: 'http://tts-audio:8090',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 30,
    lastError: null,
    latencyMs: 64,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'code_sandbox',
    nodeLocation: 'sandbox_isolated',
    endpointUrl: 'http://code-sandbox:8070',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 30,
    lastError: null,
    latencyMs: 19,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'defensive_audit',
    nodeLocation: 'sandbox_isolated',
    endpointUrl: 'http://defensive-audit:8075',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 45,
    lastError: null,
    latencyMs: 41,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
  {
    worker: 'mcp_hub',
    nodeLocation: 'vps_local',
    endpointUrl: 'http://mcp-hub:8060',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 30,
    lastError: null,
    latencyMs: 14,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T16:00:00.000Z',
  },
];

export const SEED_APPROVALS: ApprovalItem[] = [
  {
    id: 'apr-01',
    riskLevel: 'high',
    proposedAction: 'Apply automated backup snapshot restore test on staging Qdrant collection before LightRAG schema migration',
    affectedResources: ['qdrant/workspace_default', 'backup/2026-12-21-0300z.tar.zst'],
    backupSnapshotReady: true,
    status: 'pending',
    requestedAt: '2026-12-21T15:52:00.000Z',
  },
  {
    id: 'apr-02',
    riskLevel: 'medium',
    proposedAction: 'Allow Browser-Use LAM read-only session to visit docs.tailscale.com and qdrant.tech for architecture verification',
    affectedResources: ['lam-browser/egress-allowlist'],
    backupSnapshotReady: true,
    status: 'pending',
    requestedAt: '2026-12-21T15:58:00.000Z',
  },
  {
    id: 'apr-03',
    riskLevel: 'destructive',
    proposedAction: 'Prune stale ComfyUI intermediate cache frames older than 14 days on Tailscale GPU worker',
    affectedResources: ['gpu-worker:/var/lib/comfyui/temp'],
    backupSnapshotReady: true,
    status: 'approved',
    requestedAt: '2026-12-21T14:30:00.000Z',
    decidedAt: '2026-12-21T14:33:12.000Z',
  },
];

export const SEED_FINDINGS: DefensiveFinding[] = [
  {
    id: 'fnd-101',
    tool: 'trivy_config',
    severity: 'high',
    ruleId: 'AVD-DS-0002',
    title: 'Container process defaults to root user in optional custom pipeline image',
    filePath: 'services/openwebui_pipelines/Dockerfile',
    lineNumber: 14,
    cweId: 'CWE-250',
    remediation: 'Add a dedicated non-root user (`USER 10001:10001`) before ENTRYPOINT and combine with `cap_drop: ["ALL"]`.',
  },
  {
    id: 'fnd-102',
    tool: 'semgrep',
    severity: 'medium',
    ruleId: 'python.lang.security.audit.subprocess-shell-true',
    title: 'Avoid shell=True when invoking FFmpeg mobile transcode pipeline',
    filePath: 'services/media_studio/server.py',
    lineNumber: 88,
    cweId: 'CWE-78',
    remediation: 'Pass an explicit argv list with validated numeric flags and `shell=False`.',
  },
  {
    id: 'fnd-103',
    tool: 'bandit',
    severity: 'medium',
    ruleId: 'B104',
    title: 'Service binds all interfaces inside Compose overlay check',
    filePath: 'services/gateway/main.py',
    lineNumber: 204,
    cweId: 'CWE-605',
    remediation: 'Confirm host ports remain unmapped in docker-compose.yml so only Caddy terminates external TLS.',
  },
  {
    id: 'fnd-104',
    tool: 'pip_audit',
    severity: 'low',
    ruleId: 'PYSEC-2026-114',
    title: 'Transitive lock bump recommended for HTTP client parser',
    filePath: 'services/gateway/requirements.lock',
    lineNumber: 42,
    cweId: 'CWE-400',
    remediation: 'Regenerate `uv.lock` and pinned requirements with patched patch release.',
  },
  {
    id: 'fnd-105',
    tool: 'yara_triage',
    severity: 'info',
    ruleId: 'BASELINE_ENCODED_PAYLOAD_REVIEW',
    title: 'Base64 test fixture matched static informational triage rule',
    filePath: 'tests/verify_superstudio.py',
    lineNumber: 129,
    cweId: null,
    remediation: 'Confirm fixture is intentional JPEG header test data for VoiceFrameEnvelope schema check.',
  },
];

export const SEED_MEMORY_BLOCKS: MemoryBlock[] = [
  {
    id: 'mem-1',
    workspaceId: 'default',
    label: 'core_persona',
    tier: 'core_persona',
    content: 'Principal AI Systems & Security Architect. Prioritize zero-shortcut production implementations, defensive-only security boundaries, strict Pydantic v2 contracts, and opaque-origin iframe isolation.',
    readOnly: true,
    updatedAt: '2026-12-21T15:00:00.000Z',
  },
  {
    id: 'mem-2',
    workspaceId: 'default',
    label: 'core_project',
    tier: 'core_project',
    content: 'Frontier Super-Studio deployment targets a CPU VPS control plane (Caddy, Open WebUI, Gateway, Qdrant, LightRAG, Letta, LiteLLM, Defensive Audit) paired with an optional Tailscale GPU Worker (100.64.0.42).',
    readOnly: false,
    updatedAt: '2026-12-21T15:40:00.000Z',
  },
  {
    id: 'mem-3',
    workspaceId: 'default',
    label: 'archival_phase1_notes',
    tier: 'archival_episodic',
    content: 'Phase 1 locked 18 StrEnums and 73 Pydantic v2 contracts in shared/schemas.py. Offensive tools (PentAGI, SpiderFoot, Sherlock, Katana, Radare2) excluded and replaced with Semgrep/Bandit/Ruff/pip-audit/Trivy/YARA.',
    readOnly: false,
    updatedAt: '2026-12-21T15:48:00.000Z',
  },
];

export const SEED_ARTIFACTS: ArtifactDoc[] = [
  {
    id: 'art-topology',
    title: 'Zero-Trust Network Topology Preview',
    kind: 'html',
    currentRevision: 1,
    updatedAt: '2026-12-21T15:55:00.000Z',
    revisions: [
      {
        revision: 1,
        sha256: '4a9f0c11b3e82409f2d8c7a3e6b1f9a0d2c4e6f8a0b2c4d6e8f0a2b4c6d8e0f1',
        summary: 'Initial isolated Docker network diagram preview',
        appliedHunksCount: 0,
        createdAt: '2026-12-21T15:55:00.000Z',
        content: '',
      },
    ],
    content: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #0B0E14; color: #E2E8F0; font-family: system-ui, -apple-system, sans-serif; }
  h1 { font-size: 18px; margin: 0 0 6px; font-weight: 600; color: #F8FAFC; }
  p.sub { margin: 0 0 20px; font-size: 12px; color: #94A3B8; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .zone { background: #121721; border: 1px solid rgba(148,163,184,0.18); border-radius: 8px; padding: 14px; }
  .zone h2 { margin: 0 0 8px; font-size: 13px; color: #38BDF8; font-weight: 600; }
  .zone ul { margin: 0; padding-left: 16px; font-size: 12px; line-height: 1.65; color: #CBD5E1; }
  .meta { margin-top: 8px; font-size: 11px; color: #64748B; font-family: ui-monospace, monospace; }
  .bridge { margin-top: 12px; border: 1px dashed rgba(56,189,248,0.45); background: rgba(56,189,248,0.06); border-radius: 8px; padding: 12px 14px; font-size: 12px; }
</style>
</head>
<body>
  <h1>Frontier Super-Studio Isolated Network Plane</h1>
  <p class="sub">Opaque-origin sandbox preview · Zero public ports except Caddy TLS 443</p>
  <div class="grid">
    <div class="zone">
      <h2>edge_net · 172.28.10.0/24</h2>
      <ul>
        <li>Caddy 2 (Auto-TLS, Device Hints)</li>
        <li>Open WebUI + Control Panel</li>
        <li>FastAPI Gateway (/api/v1, /ws/voice)</li>
      </ul>
      <div class="meta">internal: false · ingress 80/443</div>
    </div>
    <div class="zone">
      <h2>core_ai_net · 172.28.20.0/24</h2>
      <ul>
        <li>LangGraph Intent Router &amp; ToT</li>
        <li>LiteLLM Proxy (fallback aliases)</li>
        <li>Central Schema-Validated MCP Hub</li>
      </ul>
      <div class="meta">internal: true · zero internet egress</div>
    </div>
    <div class="zone">
      <h2>rag_mem_net · 172.28.30.0/24</h2>
      <ul>
        <li>Qdrant (BGE-M3 dense + sparse)</li>
        <li>LightRAG Knowledge Graph</li>
        <li>Letta (MemGPT) + PostgreSQL 16</li>
      </ul>
      <div class="meta">internal: true · backup snapshot guarded</div>
    </div>
    <div class="zone">
      <h2>sandbox_net &amp; sec_audit_net</h2>
      <ul>
        <li>Code Sandbox (Pytest/Ruff, cap_drop ALL)</li>
        <li>Defensive SAST (Semgrep, Bandit, Trivy)</li>
        <li>Read-only mount (/workspace:ro)</li>
      </ul>
      <div class="meta">internal: true · air-gapped execution</div>
    </div>
  </div>
  <div class="bridge">
    <strong>Tailscale WireGuard Mesh (100.x.y.z):</strong> VPS Control Plane → Optional GPU Worker (vLLM / Ollama · ComfyUI FLUX.1 &amp; Wan 2.1 · Kokoro-82M / F5-TTS). Mutual bearer auth + circuit breaker fallback.
  </div>
</body>
</html>`,
  },
  {
    id: 'art-schemas',
    title: 'Phase 1 Shared Contract Snippet',
    kind: 'markdown',
    currentRevision: 1,
    updatedAt: '2026-12-21T15:50:00.000Z',
    revisions: [
      {
        revision: 1,
        sha256: 'c7e2f4b8a1d3e5f7a9b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4',
        summary: 'Initial contract summary',
        appliedHunksCount: 0,
        createdAt: '2026-12-21T15:50:00.000Z',
        content: '',
      },
    ],
    content: `# shared/schemas.py — Master Contract Summary

Version: 1.0.0 · 18 StrEnums · 73 Strict Pydantic v2 Models

## Core Guarantees
- \`extra="forbid"\` and \`frozen=True\` on immutable manifests, snapshots, and audit records.
- Safe relative-path validators rejecting absolute paths and \`..\` traversal segments.
- Strict \`AuditToolName\` scope: Semgrep, Bandit, Ruff, pip-audit, Trivy, CycloneDX SBOM, and YARA triage.
- Opaque-origin iframe CSP default on every \`ArtifactDocument\`.

## Key State Enums
- HardwareTier: \`tier0_vps_micro\` → \`tier5_cluster_dual_gpu\`
- ClientClass: \`desktop\`, \`tablet\`, \`mobile\`, \`cli_api\`
- CircuitState: \`closed\`, \`open\`, \`half_open\`
- IntentType: 12 executive router dispatch branches`,
  },
];

// Keep initial revision content synced without duplicating huge literals
for (const doc of SEED_ARTIFACTS) {
  if (doc.revisions[0] && !doc.revisions[0].content) {
    doc.revisions[0].content = doc.content;
  }
}
