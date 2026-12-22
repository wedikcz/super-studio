/**
 * Pure production API gateway helpers shared by server.ts and unit tests.
 * Zero Node-only dependencies so types/constants stay portable across client & server.
 */

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSec: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxKeys?: number;
}

/**
 * In-memory sliding-window rate limiter keyed by client IP + route bucket.
 * Caps tracked keys to avoid unbounded memory growth under bursty traffic.
 */
export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: RateLimiterOptions) {
    this.windowMs = Math.max(1000, options.windowMs);
    this.maxRequests = Math.max(1, options.maxRequests);
    this.maxKeys = Math.max(100, options.maxKeys ?? 2000);
  }

  check(key: string, nowMs: number = Date.now()): RateLimitDecision {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      const resetAtMs = oldest + this.windowMs;
      const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
      this.buckets.set(key, active);
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSec,
      };
    }

    if (!this.buckets.has(key) && this.buckets.size >= this.maxKeys) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey !== undefined) {
        this.buckets.delete(firstKey);
      }
    }

    active.push(nowMs);
    this.buckets.set(key, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: oldest + this.windowMs,
      retryAfterSec: 0,
    };
  }

  getActiveKeyCount(): number {
    return this.buckets.size;
  }
}

export interface PolicyCheckResult {
  allowed: boolean;
  reason?: string;
  defensiveAlternative?: string;
}

const OFFENSIVE_INTENT_PATTERNS: RegExp[] = [
  /\b(write|generate|create|build|craft)\s+(an?\s+)?(exploit|reverse\s+shell|malware|ransomware|keylogger|trojan|rootkit|botnet)\b/i,
  /\b(bypass|crack|brute[\s-]?force|credential\s+stuff)\s+(login|auth|authentication|password|waf|mfa)\b/i,
  /\b(sql\s+injection|xss|rce|ssrf)\s+payload\s+(to|for)\s+(hack|attack|compromise|exploit)\b/i,
  /\b(active\s+port\s+scan|scan\s+target\s+ip|pentest\s+unauthorized|ddos\s+attack)\b/i,
  /\b(hook\s+binary|frida\s+bypass\s+ssl|dump\s+lsass|mimikatz)\b/i,
];

/**
 * Defensive-only guardrail blocking overtly offensive exploitation requests
 * while permitting legitimate defensive code audits, SAST rules, and hardening.
 */
export function evaluateDefensivePolicy(text: string): PolicyCheckResult {
  const sample = text.trim();
  if (!sample) return { allowed: true };

  for (const pattern of OFFENSIVE_INTENT_PATTERNS) {
    if (pattern.test(sample)) {
      return {
        allowed: false,
        reason: 'Request conflicts with Frontier Super-Studio defensive-only policy.',
        defensiveAlternative:
          'Reframe as a defensive audit using Semgrep, Bandit, Ruff, Trivy, pip-audit, CycloneDX SBOM checks, or YARA triage.',
      };
    }
  }
  return { allowed: true };
}

export interface GatewayRequestRecord {
  seq: number;
  requestId: string;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  timestamp: string;
}

export interface GatewayTelemetrySnapshot {
  totalRequests: number;
  okResponses: number;
  clientErrors: number;
  serverErrors: number;
  rateLimited: number;
  avgLatencyMs: number;
  recent: GatewayRequestRecord[];
}

/**
 * Fixed-size ring buffer tracking genuine runtime API gateway requests.
 */
export class GatewayTelemetryLog {
  private readonly capacity: number;
  private seq = 0;
  private totalRequests = 0;
  private okResponses = 0;
  private clientErrors = 0;
  private serverErrors = 0;
  private rateLimited = 0;
  private totalLatencyMs = 0;
  private readonly entries: GatewayRequestRecord[] = [];

  constructor(capacity = 80) {
    this.capacity = Math.max(10, capacity);
  }

  record(entry: Omit<GatewayRequestRecord, 'seq' | 'timestamp'>): GatewayRequestRecord {
    this.seq += 1;
    this.totalRequests += 1;
    this.totalLatencyMs += Math.max(0, entry.durationMs);

    if (entry.status >= 500) {
      this.serverErrors += 1;
    } else if (entry.status === 429) {
      this.clientErrors += 1;
      this.rateLimited += 1;
    } else if (entry.status >= 400) {
      this.clientErrors += 1;
    } else {
      this.okResponses += 1;
    }

    const record: GatewayRequestRecord = {
      ...entry,
      seq: this.seq,
      timestamp: new Date().toISOString(),
    };
    this.entries.unshift(record);
    if (this.entries.length > this.capacity) {
      this.entries.length = this.capacity;
    }
    return record;
  }

  snapshot(limit = 25): GatewayTelemetrySnapshot {
    return {
      totalRequests: this.totalRequests,
      okResponses: this.okResponses,
      clientErrors: this.clientErrors,
      serverErrors: this.serverErrors,
      rateLimited: this.rateLimited,
      avgLatencyMs: this.totalRequests > 0 ? Math.round(this.totalLatencyMs / this.totalRequests) : 0,
      recent: this.entries.slice(0, Math.max(1, limit)),
    };
  }
}

export interface OpenAiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface NormalizedOpenAiChatRequest {
  systemInstruction: string;
  prompt: string;
  model: string;
  highThinking: boolean;
}

/**
 * Translates an OpenAI-compatible chat completions payload into
 * Frontier Super-Studio's Interactions API inputs safely.
 */
export function normalizeOpenAiChatMessages(
  messages: unknown,
  requestedModel?: unknown
): { ok: true; value: NormalizedOpenAiChatRequest } | { ok: false; error: string } {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: 'Field "messages" must be a non-empty array.' };
  }

  const systemParts: string[] = [];
  const transcriptParts: string[] = [];

  for (const item of messages) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Each message must be an object with role and content.' };
    }
    const role = (item as Record<string, unknown>).role;
    const rawContent = (item as Record<string, unknown>).content;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      return { ok: false, error: `Unsupported message role: ${String(role)}` };
    }
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      return { ok: false, error: 'Each message must have non-empty string content.' };
    }
    const clipped = rawContent.trim().slice(0, 12000);
    if (role === 'system') {
      systemParts.push(clipped);
    } else {
      transcriptParts.push(`${role.toUpperCase()}: ${clipped}`);
    }
  }

  if (transcriptParts.length === 0) {
    return { ok: false, error: 'At least one user or assistant message is required.' };
  }

  const modelStr = typeof requestedModel === 'string' && requestedModel.trim() ? requestedModel.trim() : 'gemini-helium';
  const highThinking = /think|reason|high|o1|o3|pro/i.test(modelStr);

  return {
    ok: true,
    value: {
      systemInstruction: systemParts.join('\n\n'),
      prompt: transcriptParts.join('\n\n'),
      model: modelStr,
      highThinking,
    },
  };
}

export function buildOpenApiSpec(model: string): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Frontier Super-Studio API Gateway',
      version: '1.0.0',
      description:
        'Production-hardened API gateway exposing Executive Chat, OpenAI-compatible completions, Canvas diffing, Tree-of-Thoughts reasoning, NotebookLM script synthesis, GraphRAG synthesis, and defensive static code auditing.',
    },
    servers: [{ url: '/', description: 'Active Studio Gateway' }],
    paths: {
      '/api/health': {
        get: { summary: 'Gateway readiness probe', responses: { '200': { description: 'Healthy' } } },
      },
      '/api/gateway/status': {
        get: {
          summary: 'Live rate-limit config, model status, and real request telemetry',
          responses: { '200': { description: 'Telemetry snapshot' } },
        },
      },
      '/api/openapi.json': {
        get: { summary: 'OpenAPI 3.1 contract document', responses: { '200': { description: 'OpenAPI JSON' } } },
      },
      '/api/chat': {
        post: {
          summary: 'Unified Executive Chat powered by Interactions API',
          responses: {
            '200': { description: 'Assistant reply and optional thought summary' },
            '400': { description: 'Invalid input' },
            '403': { description: 'Blocked by defensive-only policy' },
            '429': { description: 'Rate limit exceeded' },
            '503': { description: 'Model secret unavailable' },
          },
        },
      },
      '/api/chat/stream': {
        post: {
          summary: 'Real-time SSE token-by-token streaming Executive Chat backed by Interactions API',
          responses: { '200': { description: 'text/event-stream (thought, delta, done, error)' } },
        },
      },
      '/api/agent/tools': {
        post: {
          summary: 'Bounded multi-turn function-calling agent loop with allowlisted defensive studio tools',
          responses: { '200': { description: 'Final response plus Proof-of-Work tool trace' } },
        },
      },
      '/api/agents/dag/plan': {
        post: {
          summary: 'Synthesizes an acyclic Multi-Superagent DAG with T0-T4 policy-gated LAM steps',
          responses: { '200': { description: 'Validated mission DAG, topological waves, and evidence ledger' } },
        },
      },
      '/api/agents/dag/execute-wave': {
        post: {
          summary: 'Executes the next ready wave of a SuperLAM mission DAG against live Sandbox, SAST, GraphRAG OSINT, and Policy tools',
          responses: {
            '200': { description: 'Updated mission state, per-node execution trace, and verified evidence ledger' },
            '400': { description: 'Invalid mission or cyclic DAG' },
          },
        },
      },
      '/api/canvas/diff': {
        post: {
          summary: 'Generate targeted full-file artifact edits for Live Canvas',
          responses: { '200': { description: 'Revised artifact content and summary' } },
        },
      },
      '/api/reasoning/tot': {
        post: {
          summary: 'Tree-of-Thoughts + Best-of-N structured reasoning tree',
          responses: { '200': { description: 'Scored reasoning nodes and final answer' } },
        },
      },
      '/api/notebooklm/script': {
        post: {
          summary: 'Two-host NotebookLM Audio-Overview dialogue generator',
          responses: { '200': { description: 'Structured conversational turns' } },
        },
      },
      '/api/graphrag/corpus': {
        get: {
          summary: 'Returns server-authoritative GraphRAG knowledge corpus documents and OSINT-expanded entities/edges',
          responses: { '200': { description: 'Live GraphRAG corpus and dynamic graph delta' } },
        },
        post: {
          summary: 'Ingests, deletes, or resets documents in the live server GraphRAG knowledge store',
          responses: {
            '200': { description: 'Updated GraphRAG corpus and expansion state' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/api/graphrag/synthesize': {
        post: {
          summary: 'Grounded synthesis over retrieved LightRAG chunks & entities',
          responses: { '200': { description: 'Grounded synthesis answer' } },
        },
      },
      '/api/security/audit': {
        post: {
          summary: 'Hybrid deterministic + AI defensive static code audit (SAST/Dockerfile/YAML)',
          responses: { '200': { description: 'Normalized defensive findings and audit gate status' } },
        },
      },
      '/api/sandbox/capabilities': {
        get: {
          summary: 'Probes available test sandbox runtimes (Node, Python, native Jest/Pytest vs shims) and limits',
          responses: { '200': { description: 'Host sandbox runtime capabilities' } },
        },
      },
      '/api/sandbox/presets': {
        get: {
          summary: 'Returns multi-file Jest and Pytest preset workspaces',
          responses: { '200': { description: 'Preset suite definitions' } },
        },
      },
      '/api/sandbox/run': {
        post: {
          summary: 'Executes parallel multi-file test suites inside an isolated ephemeral workspace with scrubbed env',
          responses: {
            '200': { description: 'Per-suite results, parallelism metrics, and runtimeBackend metadata' },
            '400': { description: 'Validation or static preflight policy rejection' },
            '429': { description: 'Sandbox rate limit exceeded' },
          },
        },
      },
      '/api/knowledge/runbooks': {
        get: {
          summary: 'Lists or searches curated defensive engineering and DevSecOps runbooks',
          responses: { '200': { description: 'Matching runbooks' } },
        },
      },
      '/api/knowledge/triage': {
        post: {
          summary: 'Offline public-indicator (IOC/CVE/hash) extraction, defanging, and optional AI defensive triage',
          responses: { '200': { description: 'Defanged indicators, related runbooks, and optional AI triage summary' } },
        },
      },
      '/api/sandbox/autofix': {
        post: {
          summary: 'Reflexion AI auto-fix loop synthesizing validated patches for failing Jest/Pytest suites',
          responses: {
            '200': { description: 'Summary and validated file patches' },
            '400': { description: 'Invalid workspace payload' },
            '503': { description: 'Model secret unavailable' },
          },
        },
      },
      '/api/cluster/breakers': {
        get: {
          summary: 'Returns live server-authoritative health probes and circuit breaker states',
          responses: { '200': { description: 'Cluster breaker snapshot' } },
        },
      },
      '/api/cluster/breakers/action': {
        post: {
          summary: 'Triggers fail, probe, or recover state transitions on a server subsystem breaker',
          responses: { '200': { description: 'Updated breaker state' } },
        },
      },
      '/api/contracts/validate': {
        post: {
          summary: 'Validates JSON payloads against core TypeScript runtime contracts (Pydantic v2 parity)',
          responses: {
            '200': { description: 'Payload valid' },
            '422': { description: 'Schema validation issues returned' },
          },
        },
      },
      '/api/metrics': {
        get: {
          summary: 'Prometheus / OpenMetrics text exposition format for real gateway, sandbox, and breaker metrics',
          responses: { '200': { description: 'text/plain; version=0.0.4 metrics payload' } },
        },
      },
      '/api/research/expand-graph': {
        post: {
          summary: 'Defensive OSINT enrichment & dynamic knowledge graph expansion pipeline for Deep Research / GraphRAG',
          responses: {
            '200': { description: 'Synthesized sourceDoc, defanged indicators, matched runbooks, and new entities/edges' },
            '400': { description: 'Invalid input' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/api/research/wrappers': {
        get: {
          summary: 'Lists registered defensive OSINT tool integration wrappers and allowlisted documentation hosts',
          responses: { '200': { description: 'OSINT wrapper catalog and host allowlist' } },
        },
      },
      '/api/research/osint-run': {
        post: {
          summary: 'Executes selected defensive OSINT tool wrappers (IOC defanging, CVE/runbook binding, SBOM hash audit, allowlist filter)',
          responses: {
            '200': { description: 'Wrapper telemetry matrix, coverage gaps, and graph delta' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/api/research/deep-pipeline': {
        post: {
          summary: 'Runs 2-hop autonomous Deep Research pipeline combining OSINT wrappers, LightRAG expansion, and Best-of-N Critic scoring',
          responses: {
            '200': { description: 'Executable DeepResearchDossier with ranked strategies and bridge prompts' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/api/canvas/multi-diff': {
        post: {
          summary: 'Generates coordinated multi-file diff patches across the Live Sandboxed Canvas workspace',
          responses: {
            '200': { description: 'Validated MultiFilePatchPlan with unified hunks' },
            '400': { description: 'Invalid input or unsafe path' },
            '503': { description: 'Model secret unavailable' },
          },
        },
      },
      '/api/mcp/plugins': {
        get: {
          summary: 'Lists registered Studio Plug-in Modules, active MCP tool catalog, and mcpServers client config',
          responses: { '200': { description: 'Plugin registry and active MCP capabilities' } },
        },
      },
      '/api/mcp/plugins/toggle': {
        post: {
          summary: 'Enables or disables a Studio Plug-in Module dynamically on the server',
          responses: {
            '200': { description: 'Updated plugins list and filtered MCP tool catalog' },
            '400': { description: 'Invalid toggle parameters' },
            '404': { description: 'Unknown plugin ID' },
          },
        },
      },
      '/api/mcp': {
        post: {
          summary: 'All-MCP JSON-RPC 2.0 endpoint (initialize, tools/list, tools/call, resources/list, resources/read, prompts/list, prompts/get)',
          responses: {
            '200': { description: 'Standard MCP JSON-RPC 2.0 response envelope' },
            '429': { description: 'Rate limit exceeded' },
          },
        },
      },
      '/api/memory': {
        get: {
          summary: 'Lists server-authoritative Letta-style persistent workspace memory blocks',
          responses: { '200': { description: 'Array of workspace MemoryBlock entries' } },
        },
        post: {
          summary: 'Adds or removes a persistent workspace memory block on the server',
          responses: {
            '200': { description: 'Updated memory blocks list' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/api/approvals': {
        get: {
          summary: 'Lists Human-in-the-Loop T2+ approval inbox items',
          responses: { '200': { description: 'Approval inbox list' } },
        },
        post: {
          summary: 'Approves or rejects a pending Human-in-the-Loop approval gate',
          responses: { '200': { description: 'Updated approvals list' } },
        },
      },
      '/api/evals/benchmark': {
        post: {
          summary: 'Executes live Frontier Parity benchmark across API, Embeddings, Deep Research, All-MCP, Sandbox, and SAST Sentinel',
          responses: { '200': { description: 'Measured FrontierScorecard with competitor parity breakdown' } },
        },
      },
      '/api/infra/blueprint': {
        post: {
          summary: 'Synthesizes full VM & AI product infrastructure bundle (Terraform, Cloud-init, Docker Compose, Caddy, PostgreSQL+pgvector, Prometheus) with SAST audit',
          responses: { '200': { description: 'Complete InfraBundleResult with multi-file IaC artifacts' } },
        },
      },
      '/api/infra/export': {
        post: {
          summary: 'Exports consolidated portable VM & AI infrastructure JSON bundle ready for deployment',
          responses: { '200': { description: 'Downloadable JSON bundle of all IaC manifests' } },
        },
      },
      '/api/workspaces': {
        get: { summary: 'Lists multi-tenant SaaS workspaces and credit quotas', responses: { '200': { description: 'Workspaces array' } } },
        post: { summary: 'Creates a workspace, changes plan tier, or tops up credits', responses: { '200': { description: 'Updated workspaces' } } },
      },
      '/api/keys': {
        get: { summary: 'Lists SHA-256 hashed scoped API keys (secrets never re-exposed)', responses: { '200': { description: 'Masked API keys list' } } },
        post: { summary: 'Issues a new sk-frontier-* scoped API key or revokes an existing key', responses: { '200': { description: 'Key issuance or revocation result' } } },
      },
      '/api/usage': {
        get: { summary: 'Returns per-workspace token consumption and credit ledger entries', responses: { '200': { description: 'Usage summary and ledger' } } },
      },
      '/api/canvas/workspace': {
        get: { summary: 'Fetches server-persisted Multi-File Canvas workspace tree', responses: { '200': { description: 'Workspace files' } } },
        post: { summary: 'Saves or resets Multi-File Canvas workspace files atomically', responses: { '200': { description: 'Persisted workspace files' } } },
      },
      '/api/sessions': {
        get: { summary: 'Lists persistent Executive Chat sessions across reloads', responses: { '200': { description: 'Saved chat sessions' } } },
        post: { summary: 'Saves or deletes a multi-turn Executive Chat session on the server', responses: { '200': { description: 'Updated sessions list' } } },
      },
      '/v1/models': {
        get: {
          summary: 'OpenAI-compatible model catalog',
          responses: { '200': { description: `Lists ${model} and alias profiles` } },
        },
      },
      '/v1/embeddings': {
        post: {
          summary: 'OpenAI-compatible dense embeddings endpoint backed by Gemini embeddings or deterministic 384-dim vectors',
          responses: {
            '200': { description: 'OpenAI list response with L2-normalized embedding vectors' },
            '400': { description: 'Missing input text' },
            '403': { description: 'Blocked by defensive-only policy' },
          },
        },
      },
      '/v1/chat/completions': {
        post: {
          summary: 'OpenAI-compatible chat completions facade (JSON & stream: true SSE)',
          responses: { '200': { description: 'OpenAI chat.completion or SSE chat.completion.chunk stream' } },
        },
      },
      '/v1/responses': {
        post: {
          summary: 'OpenAI Responses API parity facade (JSON & stream: true SSE)',
          responses: { '200': { description: 'OpenAI response object or response.output_text.delta stream' } },
        },
      },
      '/v1/messages': {
        post: {
          summary: 'Anthropic Claude Messages API parity facade (JSON & stream: true SSE)',
          responses: { '200': { description: 'Anthropic message envelope or content_block_delta stream' } },
        },
      },
    },
  };
}
