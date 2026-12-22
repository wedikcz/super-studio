/**
 * Frontier Super-Studio Core Production Engine:
 * - Runtime Contract Validation (Pydantic v2 parity in strict TypeScript)
 * - Reflexion Auto-Fix Patch Validation
 * - Prometheus / OpenMetrics Text Exposition Formatter
 */

import { SANDBOX_LIMITS, validateSandboxPath, type SandboxFile } from './sandboxContracts.ts';
import type { CircuitBreakerRecord } from './contracts.ts';

export type ContractName =
  | 'HardwareProbeInput'
  | 'SandboxRunRequest'
  | 'DefensiveAuditRequest'
  | 'KnowledgeTriageRequest'
  | 'DagPlanRequest';

export interface ContractValidationIssue {
  field: string;
  message: string;
}

export interface ContractValidationResult {
  ok: boolean;
  contract: ContractName;
  issues: ContractValidationIssue[];
  checkedAt: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates unknown JSON payloads against Frontier Super-Studio's core contracts.
 */
export function validateContractPayload(
  contract: ContractName,
  payload: unknown
): ContractValidationResult {
  const issues: ContractValidationIssue[] = [];
  const checkedAt = new Date().toISOString();

  if (!isPlainObject(payload)) {
    return {
      ok: false,
      contract,
      issues: [{ field: '$root', message: 'Payload must be a JSON object.' }],
      checkedAt,
    };
  }

  if (contract === 'HardwareProbeInput') {
    if (typeof payload.hostname !== 'string' || !payload.hostname.trim()) {
      issues.push({ field: 'hostname', message: 'Must be a non-empty string.' });
    }
    if (payload.cpuArch !== 'x86_64' && payload.cpuArch !== 'arm64') {
      issues.push({ field: 'cpuArch', message: 'Must be "x86_64" or "arm64".' });
    }
    if (typeof payload.ramTotalMb !== 'number' || !Number.isFinite(payload.ramTotalMb) || payload.ramTotalMb < 1024) {
      issues.push({ field: 'ramTotalMb', message: 'Must be a number >= 1024.' });
    }
    if (payload.gpuVendor !== 'none' && payload.gpuVendor !== 'nvidia' && payload.gpuVendor !== 'amd_rocm') {
      issues.push({ field: 'gpuVendor', message: 'Must be "none", "nvidia", or "amd_rocm".' });
    }
    if (typeof payload.gpuCount !== 'number' || !Number.isInteger(payload.gpuCount) || payload.gpuCount < 0) {
      issues.push({ field: 'gpuCount', message: 'Must be a non-negative integer.' });
    }
    if (
      typeof payload.gpuVramPerCardMb !== 'number' ||
      !Number.isFinite(payload.gpuVramPerCardMb) ||
      payload.gpuVramPerCardMb < 0
    ) {
      issues.push({ field: 'gpuVramPerCardMb', message: 'Must be a number >= 0.' });
    }
  } else if (contract === 'SandboxRunRequest') {
    if (payload.runner !== 'jest' && payload.runner !== 'pytest' && payload.runner !== 'node_test') {
      issues.push({ field: 'runner', message: 'Must be "jest", "pytest", or "node_test".' });
    }
    if (!Array.isArray(payload.files) || payload.files.length === 0) {
      issues.push({ field: 'files', message: 'Must be a non-empty array of { path, content } objects.' });
    } else if (payload.files.length > SANDBOX_LIMITS.maxFiles) {
      issues.push({ field: 'files', message: `Cannot exceed ${SANDBOX_LIMITS.maxFiles} files.` });
    } else {
      payload.files.forEach((entry, idx) => {
        if (!isPlainObject(entry)) {
          issues.push({ field: `files[${idx}]`, message: 'Must be an object with path and content.' });
          return;
        }
        const pathCheck = validateSandboxPath(typeof entry.path === 'string' ? entry.path : '');
        if (!pathCheck.ok) {
          issues.push({ field: `files[${idx}].path`, message: pathCheck.error });
        }
        if (typeof entry.content !== 'string') {
          issues.push({ field: `files[${idx}].content`, message: 'Must be a string.' });
        }
      });
    }
    if (
      payload.concurrency !== undefined &&
      (typeof payload.concurrency !== 'number' || payload.concurrency < 1 || payload.concurrency > SANDBOX_LIMITS.maxConcurrency)
    ) {
      issues.push({ field: 'concurrency', message: `Must be between 1 and ${SANDBOX_LIMITS.maxConcurrency}.` });
    }
  } else if (contract === 'DefensiveAuditRequest') {
    if (typeof payload.code !== 'string' || !payload.code.trim()) {
      issues.push({ field: 'code', message: 'Must be a non-empty code/config snippet string.' });
    }
    if (
      payload.language !== undefined &&
      payload.language !== 'auto' &&
      payload.language !== 'dockerfile' &&
      payload.language !== 'python' &&
      payload.language !== 'typescript' &&
      payload.language !== 'yaml'
    ) {
      issues.push({ field: 'language', message: 'Must be auto, dockerfile, python, typescript, or yaml.' });
    }
  } else if (contract === 'KnowledgeTriageRequest') {
    if (typeof payload.text !== 'string' || !payload.text.trim()) {
      issues.push({ field: 'text', message: 'Must be a non-empty advisory or log text string.' });
    }
    if (payload.skipAi !== undefined && typeof payload.skipAi !== 'boolean') {
      issues.push({ field: 'skipAi', message: 'Must be a boolean if supplied.' });
    }
  } else if (contract === 'DagPlanRequest') {
    if (typeof payload.objective !== 'string' || payload.objective.trim().length < 5) {
      issues.push({ field: 'objective', message: 'Must be a string with at least 5 characters.' });
    }
    if (payload.networkScope !== undefined && payload.networkScope !== 'offline' && payload.networkScope !== 'allowlist') {
      issues.push({ field: 'networkScope', message: 'Must be "offline" or "allowlist".' });
    }
  }

  return {
    ok: issues.length === 0,
    contract,
    issues,
    checkedAt,
  };
}

export const SAMPLE_CONTRACT_PAYLOADS: Record<ContractName, Record<string, unknown>> = {
  HardwareProbeInput: {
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
  SandboxRunRequest: {
    runner: 'jest',
    concurrency: 3,
    timeoutMs: 5000,
    files: [{ path: 'tests/sample.test.js', content: "test('ok', () => expect(1).toBe(1));" }],
  },
  DefensiveAuditRequest: {
    filePath: 'infra/Dockerfile',
    language: 'dockerfile',
    code: 'FROM python:3.12-slim\nUSER appuser\n',
  },
  KnowledgeTriageRequest: {
    text: 'CVE-2026-10421 observed referencing https://owasp.org',
    skipAi: true,
  },
  DagPlanRequest: {
    objective: 'Harden hybrid VPS and Tailscale GPU worker with automated audit gates',
    networkScope: 'allowlist',
  },
};

/**
 * Validates AI-suggested Reflexion auto-fix patches strictly before returning them to the client.
 */
export function validateAutoFixPatches(
  rawPatches: unknown
): { ok: true; patches: SandboxFile[] } | { ok: false; error: string } {
  if (!Array.isArray(rawPatches) || rawPatches.length === 0) {
    return { ok: false, error: 'Model returned zero patch files.' };
  }
  if (rawPatches.length > SANDBOX_LIMITS.maxFiles) {
    return { ok: false, error: `Patch count exceeds limit (${SANDBOX_LIMITS.maxFiles}).` };
  }

  const patches: SandboxFile[] = [];
  let totalBytes = 0;
  for (const item of rawPatches) {
    if (!isPlainObject(item)) {
      return { ok: false, error: 'Each patch item must be an object with path and content.' };
    }
    const check = validateSandboxPath(typeof item.path === 'string' ? item.path : '');
    if (!check.ok) {
      return { ok: false, error: `Rejected unsafe patch path: ${check.error}` };
    }
    if (typeof item.content !== 'string') {
      return { ok: false, error: `Patch content for "${check.normalized}" must be a string.` };
    }
    const byteLen = new TextEncoder().encode(item.content).byteLength;
    if (byteLen > SANDBOX_LIMITS.maxFileBytes) {
      return { ok: false, error: `Patch "${check.normalized}" exceeds max file size.` };
    }
    totalBytes += byteLen;
    if (totalBytes > SANDBOX_LIMITS.maxTotalBytes) {
      return { ok: false, error: 'Total patch payload exceeds sandbox limit.' };
    }
    patches.push({ path: check.normalized, content: item.content });
  }

  return { ok: true, patches };
}

export interface ServerClusterBreaker {
  id: string;
  label: string;
  subsystem: 'ai_gateway' | 'sandbox' | 'knowledge' | 'compat_api';
  state: CircuitBreakerRecord['state'];
  consecutiveFailures: number;
  failureThreshold: number;
  latencyMs: number | null;
  detail: string;
  lastCheckedAt: string;
}

export interface PrometheusMetricsSnapshot {
  uptimeSeconds: number;
  model: string;
  geminiConfigured: boolean;
  totalRequests: number;
  okResponses: number;
  clientErrors: number;
  serverErrors: number;
  rateLimited: number;
  avgLatencyMs: number;
  sandboxRunsTotal: number;
  sandboxRunsPassed: number;
  sandboxRunsFailed: number;
  reflexionFixesTotal: number;
  triageRunsTotal: number;
  breakersOpen: number;
  breakersHalfOpen: number;
}

function escapePromLabel(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

/**
 * Formats live gateway, sandbox, and cluster breaker telemetry into Prometheus text exposition format.
 */
export function formatPrometheusMetrics(s: PrometheusMetricsSnapshot): string {
  const modelLabel = escapePromLabel(s.model);
  return [
    '# HELP fss_uptime_seconds Frontier Super-Studio gateway uptime in seconds.',
    '# TYPE fss_uptime_seconds gauge',
    `fss_uptime_seconds ${Math.max(0, Math.floor(s.uptimeSeconds))}`,
    '# HELP fss_model_configured Whether the upstream free-tier Gemini key is configured (1 or 0).',
    '# TYPE fss_model_configured gauge',
    `fss_model_configured{model="${modelLabel}"} ${s.geminiConfigured ? 1 : 0}`,
    '# HELP fss_gateway_requests_total Total API requests observed by the gateway.',
    '# TYPE fss_gateway_requests_total counter',
    `fss_gateway_requests_total ${s.totalRequests}`,
    '# HELP fss_gateway_responses_total Gateway responses grouped by class.',
    '# TYPE fss_gateway_responses_total counter',
    `fss_gateway_responses_total{class="ok"} ${s.okResponses}`,
    `fss_gateway_responses_total{class="client_error"} ${s.clientErrors}`,
    `fss_gateway_responses_total{class="server_error"} ${s.serverErrors}`,
    `fss_gateway_responses_total{class="rate_limited"} ${s.rateLimited}`,
    '# HELP fss_gateway_avg_latency_ms Rolling average API latency in milliseconds.',
    '# TYPE fss_gateway_avg_latency_ms gauge',
    `fss_gateway_avg_latency_ms ${Math.max(0, Math.round(s.avgLatencyMs))}`,
    '# HELP fss_sandbox_runs_total Total parallel multi-file sandbox suite executions.',
    '# TYPE fss_sandbox_runs_total counter',
    `fss_sandbox_runs_total{outcome="passed"} ${s.sandboxRunsPassed}`,
    `fss_sandbox_runs_total{outcome="failed"} ${s.sandboxRunsFailed}`,
    '# HELP fss_reflexion_autofix_total Total Reflexion AI auto-fix synthesis requests.',
    '# TYPE fss_reflexion_autofix_total counter',
    `fss_reflexion_autofix_total ${s.reflexionFixesTotal}`,
    '# HELP fss_knowledge_triage_total Total offline/AI defensive indicator triage executions.',
    '# TYPE fss_knowledge_triage_total counter',
    `fss_knowledge_triage_total ${s.triageRunsTotal}`,
    '# HELP fss_cluster_breakers_state Count of server circuit breakers in non-closed state.',
    '# TYPE fss_cluster_breakers_state gauge',
    `fss_cluster_breakers_state{state="open"} ${s.breakersOpen}`,
    `fss_cluster_breakers_state{state="half_open"} ${s.breakersHalfOpen}`,
    '',
  ].join('\n');
}
