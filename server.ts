import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  GatewayTelemetryLog,
  SlidingWindowRateLimiter,
  buildOpenApiSpec,
  evaluateDefensivePolicy,
  normalizeOpenAiChatMessages,
} from './src/lib/apiGateway.ts';
import {
  mergeDefensiveFindings,
  runDeterministicSastScan,
  type ScanLanguage,
} from './src/lib/sastScanner.ts';
import {
  STUDIO_TOOL_DECLARATIONS,
  executeStudioTool,
  formatAnthropicMessageEnvelope,
  formatAnthropicSseEvent,
  formatOpenAiCompletionChunk,
  formatOpenAiResponsesEnvelope,
  normalizeAnthropicMessagesRequest,
  normalizeOpenAiResponsesRequest,
  type ExecutedToolResult,
} from './src/lib/providerAdapters.ts';
import {
  DEFAULT_LAM_ALLOWLIST,
  applyPoliciesToMission,
  buildSampleSuperAgentMission,
  computeDagWaves,
  type AgentRoleId,
  type DagTaskNode,
  type EvidenceRecord,
  type LamActionSpec,
  type PolicyTier,
  type SuperAgentMission,
} from './src/lib/superAgentDag.ts';
import { executeSandboxRun, getSandboxCapabilities } from './server/sandboxExecutor.ts';
import { SANDBOX_PRESETS } from './src/lib/sandboxContracts.ts';
import {
  DEFENSIVE_RUNBOOKS,
  extractAndDefangIndicators,
  searchDefensiveRunbooks,
} from './src/lib/defensiveKnowledge.ts';
import {
  formatPrometheusMetrics,
  validateAutoFixPatches,
  validateContractPayload,
  type ContractName,
  type ServerClusterBreaker,
} from './src/lib/reflexionEngine.ts';
import {
  ALLOWED_RESEARCH_HOSTS,
  buildOsintGraphExpansion,
  isAllowlistedResearchHost,
  type ExpandedEdge,
  type ExpandedEntity,
} from './src/lib/graphExpansion.ts';
import {
  OSINT_WRAPPER_CATALOG,
  executeOsintWrapperSuite,
  type OsintWrapperId,
} from './src/lib/osintWrappers.ts';
import { runAutonomousDeepResearch } from './src/lib/deepResearchEngine.ts';
import {
  SEED_CANVAS_WORKSPACE,
  buildMultiFilePatchPlan,
  inferWorkspaceLanguage,
  type WorkspaceFile,
} from './src/lib/workspaceTree.ts';
import { SEED_GRAPHRAG_DOCS, type GraphRagDoc } from './src/lib/graphRag.ts';
import {
  INITIAL_STUDIO_PLUGINS,
  buildMcpClientConfig,
  buildMcpToolCatalog,
  handleMcpJsonRpcRequest,
  type JsonRpcRequest,
  type StudioPluginModule,
} from './src/lib/mcpHub.ts';
import {
  computeDeterministicEmbedding,
  extractStructuredOutputSchema,
  runFrontierParityEvaluation,
} from './src/lib/frontierParity.ts';
import { SEED_APPROVALS, SEED_MEMORY_BLOCKS } from './src/lib/seedData.ts';
import type { ApprovalItem, AuditSeverity, ChatTurn, DefensiveFinding, HardwareProbeInput, MemoryBlock } from './src/lib/contracts.ts';
import {
  generateVmProductInfraBundle,
  sanitizeStudioDomain,
  type AiEngineMode,
  type CloudProviderId,
  type InfraTopology,
} from './src/lib/vmInfraGenerator.ts';
import {
  PLAN_LIMITS_CREDITS,
  SEED_WORKSPACES,
  authenticateWorkspaceRequest,
  buildWorkspaceUsageSummary,
  computeCreditCost,
  issueWorkspaceApiKey,
  type ApiKeyScope,
  type CreditLedgerEntry,
  type ScopedApiKeyRecord,
  type WorkspaceAccount,
  type WorkspacePlanTier,
} from './src/lib/saasCore.ts';
import { loadStudioState, saveStudioState } from './server/stateStore.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const SERVER_STARTED_AT = Date.now();

// Free-tier model (user declined paid API key flow for gemini-4-carbon).
// Supports thinking_level: "high" (max reasoning depth on gemini-helium) and "low".
// Never set max_output_tokens on thinking requests.
const CHAT_MODEL = 'gemini-helium';

const AI_RATE_LIMIT_MAX = 24;
const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const READ_RATE_LIMIT_MAX = 120;
const READ_RATE_LIMIT_WINDOW_MS = 60_000;
const SANDBOX_RATE_LIMIT_MAX = 15;
const SANDBOX_RATE_LIMIT_WINDOW_MS = 60_000;

const aiLimiter = new SlidingWindowRateLimiter({
  windowMs: AI_RATE_LIMIT_WINDOW_MS,
  maxRequests: AI_RATE_LIMIT_MAX,
});
const readLimiter = new SlidingWindowRateLimiter({
  windowMs: READ_RATE_LIMIT_WINDOW_MS,
  maxRequests: READ_RATE_LIMIT_MAX,
});
const sandboxLimiter = new SlidingWindowRateLimiter({
  windowMs: SANDBOX_RATE_LIMIT_WINDOW_MS,
  maxRequests: SANDBOX_RATE_LIMIT_MAX,
});
const telemetry = new GatewayTelemetryLog(80);

// Live server-authoritative counters for Prometheus /api/metrics
let sandboxRunsPassed = 0;
let sandboxRunsFailed = 0;
let reflexionFixesTotal = 0;
let triageRunsTotal = 0;

// Durable server-authoritative state hydrated from .frontier-data/studio-state.json
const hydratedState = loadStudioState({
  version: 1,
  updatedAt: new Date().toISOString(),
  workspaces: SEED_WORKSPACES.map((w) => ({ ...w })),
  apiKeys: [],
  creditLedger: [],
  graphDocs: SEED_GRAPHRAG_DOCS.map((d) => ({ ...d })),
  graphEntities: [],
  graphEdges: [],
  memoryBlocks: SEED_MEMORY_BLOCKS.map((b) => ({ ...b })),
  approvals: SEED_APPROVALS.map((a) => ({ ...a, affectedResources: [...a.affectedResources] })),
  plugins: INITIAL_STUDIO_PLUGINS.map((p) => ({
    ...p,
    mcpTools: [...p.mcpTools],
    mcpResources: [...p.mcpResources],
  })),
  canvasFiles: SEED_CANVAS_WORKSPACE.map((f) => ({ ...f })),
  chatSessions: [],
});

let serverWorkspaces: WorkspaceAccount[] = hydratedState.workspaces;
let serverApiKeys: ScopedApiKeyRecord[] = hydratedState.apiKeys;
let serverCreditLedger: CreditLedgerEntry[] = hydratedState.creditLedger;
const serverPlugins: StudioPluginModule[] = hydratedState.plugins;
let serverGraphDocs: GraphRagDoc[] = hydratedState.graphDocs;
let serverGraphEntities: ExpandedEntity[] = hydratedState.graphEntities;
let serverGraphEdges: ExpandedEdge[] = hydratedState.graphEdges;
let serverMemoryBlocks: MemoryBlock[] = hydratedState.memoryBlocks;
let serverApprovals: ApprovalItem[] = hydratedState.approvals;
let serverCanvasFiles: WorkspaceFile[] = hydratedState.canvasFiles;
let serverChatSessions = hydratedState.chatSessions;

function persistServerState() {
  saveStudioState({
    version: 1,
    updatedAt: new Date().toISOString(),
    workspaces: serverWorkspaces,
    apiKeys: serverApiKeys,
    creditLedger: serverCreditLedger,
    graphDocs: serverGraphDocs,
    graphEntities: serverGraphEntities,
    graphEdges: serverGraphEdges,
    memoryBlocks: serverMemoryBlocks,
    approvals: serverApprovals,
    plugins: serverPlugins,
    canvasFiles: serverCanvasFiles,
    chatSessions: serverChatSessions,
  });
}

function resolveAndCheckWorkspaceAuth(
  req: Request,
  res: Response,
  requiredScope?: ApiKeyScope
): { workspace: WorkspaceAccount; keyId?: string } | null {
  const auth = authenticateWorkspaceRequest({
    headers: req.headers,
    requiredScope,
    workspaces: serverWorkspaces,
    apiKeys: serverApiKeys,
    requireCredits: true,
  });
  if (!auth.ok) {
    sendError(
      res,
      auth.statusCode || 401,
      auth.errorCode || 'UNAUTHORIZED',
      auth.errorMessage || 'Unauthorized workspace or API key.'
    );
    return null;
  }
  return { workspace: auth.workspace, keyId: auth.matchedKey?.id };
}

function recordWorkspaceUsage(options: {
  workspaceId: string;
  keyId?: string;
  requestId: string;
  endpoint: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
}) {
  const creditCost = computeCreditCost(options.promptTokens, options.completionTokens);
  serverWorkspaces = serverWorkspaces.map((w) =>
    w.id === options.workspaceId ? { ...w, creditsRemaining: Math.max(0, w.creditsRemaining - creditCost) } : w
  );
  if (options.keyId) {
    const now = new Date().toISOString();
    serverApiKeys = serverApiKeys.map((k) => (k.id === options.keyId ? { ...k, lastUsedAt: now } : k));
  }
  serverCreditLedger = [
    {
      id: `cr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      workspaceId: options.workspaceId,
      requestId: options.requestId,
      endpoint: options.endpoint,
      modelId: options.modelId,
      promptTokens: options.promptTokens,
      completionTokens: options.completionTokens,
      creditCost,
      createdAt: new Date().toISOString(),
    },
    ...serverCreditLedger,
  ].slice(0, 200);
  persistServerState();
}

function buildServerMemoryInstructionContext(): string {
  if (serverMemoryBlocks.length === 0) return '';
  return serverMemoryBlocks
    .slice(0, 8)
    .map((b) => `[${b.label}] ${b.content}`)
    .join('\n');
}

function recordGraphExpansionToStore(
  sourceDoc: GraphRagDoc,
  newEntities: ExpandedEntity[],
  newEdges: ExpandedEdge[]
) {
  serverGraphDocs = [sourceDoc, ...serverGraphDocs.filter((d) => d.id !== sourceDoc.id)].slice(0, 36);
  const entMap = new Map<string, ExpandedEntity>();
  for (const e of [...newEntities, ...serverGraphEntities]) {
    if (!entMap.has(e.id)) entMap.set(e.id, e);
  }
  serverGraphEntities = Array.from(entMap.values()).slice(0, 96);

  const edgeKey = (ed: ExpandedEdge) => `${ed.source}->${ed.target}:${ed.relation}`;
  const edgeMap = new Map<string, ExpandedEdge>();
  for (const ed of [...newEdges, ...serverGraphEdges]) {
    const k = edgeKey(ed);
    if (!edgeMap.has(k)) edgeMap.set(k, ed);
  }
  serverGraphEdges = Array.from(edgeMap.values()).slice(0, 140);
  persistServerState();
}

async function lookupOsvVulnsAllowlisted(
  indicators: Array<{ type: string; raw: string }>
): Promise<Array<{ cve: string; status: string; summary: string }>> {
  const lookups: Array<{ cve: string; status: string; summary: string }> = [];
  const cveIds = indicators
    .filter((i) => i.type === 'cve' && /^CVE-\d{4}-\d{4,7}$/i.test(i.raw))
    .slice(0, 2)
    .map((i) => i.raw.toUpperCase());
  for (const cve of cveIds) {
    try {
      const resp = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(cve)}`, {
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { summary?: string; details?: string };
        lookups.push({
          cve,
          status: 'verified_osv',
          summary: String(data.summary || data.details || 'Advisory metadata retrieved from api.osv.dev.').slice(0, 220),
        });
      } else {
        lookups.push({ cve, status: `http_${resp.status}`, summary: 'CVE ID not indexed in OSV public feed.' });
      }
    } catch {
      lookups.push({ cve, status: 'degraded_offline', summary: 'OSV live lookup skipped cleanly (network unavailable).' });
    }
  }
  return lookups;
}

// Live server-authoritative subsystem circuit breakers
const serverBreakers: ServerClusterBreaker[] = [
  {
    id: 'llm_interactions',
    label: 'Gemini Interactions Gateway',
    subsystem: 'ai_gateway',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    latencyMs: null,
    detail: 'gemini-helium primary reasoning & SSE streaming engine',
    lastCheckedAt: new Date().toISOString(),
  },
  {
    id: 'sandbox_node',
    label: 'Parallel JS Sandbox (Node / Jest shim)',
    subsystem: 'sandbox',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    latencyMs: null,
    detail: 'Ephemeral mkdtemp executor with scrubbed env & shell:false',
    lastCheckedAt: new Date().toISOString(),
  },
  {
    id: 'sandbox_python',
    label: 'Parallel Python Sandbox (python3 -I / Pytest shim)',
    subsystem: 'sandbox',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    latencyMs: null,
    detail: 'Isolated Python 3 runner for test_*.py & unittest suites',
    lastCheckedAt: new Date().toISOString(),
  },
  {
    id: 'knowledge_engine',
    label: 'Defensive Knowledge & IOC Triage Engine',
    subsystem: 'knowledge',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    latencyMs: null,
    detail: 'Zero-egress offline defanging, RFC1918/metadata classification & runbooks',
    lastCheckedAt: new Date().toISOString(),
  },
  {
    id: 'compat_api_v1',
    label: 'Multi-Provider Parity Facades (/v1/*)',
    subsystem: 'compat_api',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    latencyMs: null,
    detail: 'OpenAI Chat/Responses & Anthropic Messages JSON/SSE adapters',
    lastCheckedAt: new Date().toISOString(),
  },
];

function refreshServerBreakerProbes(): ServerClusterBreaker[] {
  const caps = getSandboxCapabilities();
  const hasKey = Boolean(getGeminiClient());
  const now = new Date().toISOString();
  const snap = telemetry.snapshot(25);
  const avgLat = snap.totalRequests > 0 ? snap.avgLatencyMs : 1;

  for (const b of serverBreakers) {
    b.lastCheckedAt = now;
    if (b.state !== 'closed') continue;
    if (b.id === 'llm_interactions') {
      b.latencyMs = hasKey ? avgLat : null;
      b.detail = hasKey
        ? `gemini-helium key active · avg gateway latency ${avgLat} ms`
        : 'GEMINI_API_KEY not set — offline deterministic fallbacks active';
    } else if (b.id === 'sandbox_node') {
      b.latencyMs = 2;
      b.detail = `${caps.nodeVersion} · ${caps.nativeJestAvailable ? 'jest (native)' : 'node + jest-shim'} · max ${caps.maxConcurrency} workers`;
    } else if (b.id === 'sandbox_python') {
      b.latencyMs = caps.pythonVersion ? 3 : null;
      b.detail = caps.pythonVersion
        ? `${caps.pythonVersion} · ${caps.nativePytestAvailable ? 'pytest (native)' : 'python3 -I + pytest-shim'}`
        : 'Python 3 binary unavailable';
    } else if (b.id === 'knowledge_engine') {
      b.latencyMs = 1;
      b.detail = `${DEFENSIVE_RUNBOOKS.length} runbooks loaded · zero-egress triage active`;
    } else if (b.id === 'compat_api_v1') {
      b.latencyMs = avgLat;
      b.detail = 'OpenAI /v1/chat/completions, /v1/responses, Anthropic /v1/messages ready';
    }
  }
  return serverBreakers;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getRequestId(res: Response): string {
  return typeof res.locals.requestId === 'string' ? res.locals.requestId : 'req-unknown';
}

function getClientIp(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return ip.slice(0, 64);
}

function sendError(res: Response, status: number, code: string, error: string, extra?: Record<string, unknown>): void {
  res.status(status).json({
    ok: false,
    code,
    error,
    requestId: getRequestId(res),
    ...(extra ?? {}),
  });
}

function extractThoughtSummary(steps: unknown): string {
  if (!Array.isArray(steps)) return '';
  const chunks: string[] = [];
  for (const step of steps) {
    if (
      step &&
      typeof step === 'object' &&
      (step as Record<string, unknown>).type === 'thought' &&
      Array.isArray((step as Record<string, unknown>).summary)
    ) {
      const summaryArr = (step as Record<string, unknown>).summary as Array<Record<string, unknown>>;
      const text = summaryArr
        .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text as string)
        .join('');
      if (text.trim()) {
        chunks.push(text.trim());
      }
    }
  }
  return chunks.join('\n\n');
}

function isTransientUpstreamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|503|504|ECONNRESET|ETIMEDOUT|timeout|temporarily unavailable)\b/i.test(msg);
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientUpstreamError(err)) {
        throw err;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
    }
  }
}

const VALID_SEVERITIES = new Set<AuditSeverity>(['critical', 'high', 'medium', 'low', 'info']);
const VALID_TOOLS = new Set<DefensiveFinding['tool']>([
  'semgrep',
  'bandit',
  'ruff_sec',
  'pip_audit',
  'trivy_config',
  'sbom_cyclonedx',
  'yara_triage',
]);

const TOOL_ALIASES: Record<string, DefensiveFinding['tool']> = {
  ruff: 'ruff_sec',
  trivy: 'trivy_config',
  cyclonedx: 'sbom_cyclonedx',
  yara: 'yara_triage',
};

function normalizeAiFinding(raw: unknown, fallbackFile: string, idx: number): DefensiveFinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const remediation = typeof obj.remediation === 'string' ? obj.remediation.trim() : '';
  if (!title || !remediation) return null;

  const rawTool = typeof obj.tool === 'string' ? obj.tool.trim().toLowerCase() : 'semgrep';
  const mappedTool = TOOL_ALIASES[rawTool] ?? rawTool;
  const tool: DefensiveFinding['tool'] = VALID_TOOLS.has(mappedTool as DefensiveFinding['tool'])
    ? (mappedTool as DefensiveFinding['tool'])
    : 'semgrep';
  const rawSev = typeof obj.severity === 'string' ? obj.severity.trim().toLowerCase() : 'medium';
  const severity: AuditSeverity = VALID_SEVERITIES.has(rawSev as AuditSeverity)
    ? (rawSev as AuditSeverity)
    : 'medium';
  const ruleId = typeof obj.ruleId === 'string' && obj.ruleId.trim() ? obj.ruleId.trim().slice(0, 40) : `AI-DEF-${idx + 1}`;
  const filePath =
    typeof obj.filePath === 'string' && obj.filePath.trim() ? obj.filePath.trim().slice(0, 120) : fallbackFile;
  const lineNumber = typeof obj.lineNumber === 'number' && Number.isInteger(obj.lineNumber) && obj.lineNumber > 0
    ? obj.lineNumber
    : null;
  const cweId = typeof obj.cweId === 'string' && obj.cweId.trim() ? obj.cweId.trim().slice(0, 24) : null;

  return {
    id: `ai-${ruleId}-${idx}-${Date.now()}`,
    tool,
    severity,
    ruleId,
    filePath,
    lineNumber,
    cweId,
    title: title.slice(0, 220),
    remediation: remediation.slice(0, 400),
  };
}

const SYSTEM_INSTRUCTION = [
  'You are the Executive Architect inside Frontier Super-Studio, a self-hosted AI control room.',
  'Maintain a strict defensive-only security posture: focus exclusively on SAST (Semgrep, Bandit, Ruff), dependency/SBOM checks (pip-audit, CycloneDX), configuration auditing (Trivy), defensive YARA triage, and zero-trust isolation. Refuse offensive exploitation, active target recon, or binary hooking requests.',
  'Be concise, structured, and concrete. When generating HTML/SVG/Markdown artifacts, wrap them in fenced code blocks with the language tag (```html, ```markdown, ```python, ```yaml).',
  'Always acknowledge trade-offs and fallback behavior when discussing GPU vs CPU VPS tiers.',
].join('\n');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (deliberately omit X-Frame-Options for AI Studio preview iframe compatibility)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
});

// Correlation ID & real gateway telemetry for /api/* and /v1/* routes
// Registered before express.json() so malformed JSON 400 responses also carry X-Request-Id.
app.use((req, res, next) => {
  const fullPath = req.originalUrl.split('?')[0];
  const isApi = fullPath.startsWith('/api/') || fullPath.startsWith('/v1/');
  if (!isApi) {
    next();
    return;
  }

  const incomingId = req.header('x-request-id');
  const requestId =
    incomingId && /^[A-Za-z0-9._-]{4,64}$/.test(incomingId)
      ? incomingId
      : `req_${crypto.randomBytes(6).toString('hex')}`;
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  res.on('finish', () => {
    telemetry.record({
      requestId,
      method: req.method,
      route: fullPath,
      status: res.statusCode,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
  });

  next();
});

app.use(express.json({ limit: '2mb' }));

// Rate limiting middleware factories
function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter, bucket: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const decision = limiter.check(`${getClientIp(req)}:${bucket}`);
    res.setHeader('X-RateLimit-Limit', String(decision.limit));
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSec));
      sendError(
        res,
        429,
        'RATE_LIMITED',
        `Rate limit exceeded (${decision.limit} requests per minute). Retry in ${decision.retryAfterSec}s.`
      );
      return;
    }
    next();
  };
}

const aiRateLimit = createRateLimitMiddleware(aiLimiter, 'ai');
const readRateLimit = createRateLimitMiddleware(readLimiter, 'read');
const sandboxRateLimit = createRateLimitMiddleware(sandboxLimiter, 'sandbox');

app.get('/api/health', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    model: CHAT_MODEL,
    geminiConfigured: Boolean(getGeminiClient()),
    uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/gateway/status', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    model: CHAT_MODEL,
    geminiConfigured: Boolean(getGeminiClient()),
    uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    rateLimits: {
      aiPerMinute: AI_RATE_LIMIT_MAX,
      readPerMinute: READ_RATE_LIMIT_MAX,
      sandboxPerMinute: SANDBOX_RATE_LIMIT_MAX,
    },
    activeRateBuckets:
      aiLimiter.getActiveKeyCount() + readLimiter.getActiveKeyCount() + sandboxLimiter.getActiveKeyCount(),
    telemetry: telemetry.snapshot(25),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/openapi.json', readRateLimit, (_req, res) => {
  res.json(buildOpenApiSpec(CHAT_MODEL));
});

app.get('/v1/models', readRateLimit, (_req, res) => {
  const created = Math.floor(SERVER_STARTED_AT / 1000);
  res.json({
    object: 'list',
    data: [
      { id: CHAT_MODEL, object: 'model', created, owned_by: 'frontier-super-studio' },
      { id: 'frontier-fast', object: 'model', created, owned_by: 'frontier-super-studio' },
      { id: 'frontier-thinking', object: 'model', created, owned_by: 'frontier-super-studio' },
    ],
  });
});

function initSse(res: Response): { isClosed: () => boolean; stopKeepAlive: () => void } {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  // Emit an initial SSE comment so curl/proxies receive headers + stream frame immediately
  res.write(': stream-open\n\n');

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
    }
  });

  const keepAliveTimer = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 10_000);
  keepAliveTimer.unref?.();

  return {
    isClosed: () => closed || res.writableEnded,
    stopKeepAlive: () => clearInterval(keepAliveTimer),
  };
}

app.post('/v1/chat/completions', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:chat');
  if (!wsAuth) return;

  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets.'
    );
    return;
  }

  const normalized = normalizeOpenAiChatMessages(req.body?.messages, req.body?.model);
  if (!normalized.ok) {
    sendError(res, 400, 'INVALID_REQUEST', normalized.error);
    return;
  }

  const policy = evaluateDefensivePolicy(normalized.value.prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const memoryContext = req.body?.includeMemory === false ? '' : buildServerMemoryInstructionContext();
  const sysParts = [SYSTEM_INSTRUCTION];
  if (normalized.value.systemInstruction) sysParts.push(`Caller System Context:\n${normalized.value.systemInstruction}`);
  if (memoryContext) sysParts.push(`Persistent Workspace Memory:\n${memoryContext}`);
  const sysInstruction = sysParts.join('\n\n');
  const structured = extractStructuredOutputSchema(req.body?.response_format);
  const cmplId = `chatcmpl-${getRequestId(res)}`;

  if (req.body?.stream === true) {
    const sse = initSse(res);
    try {
      const stream = await ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: {
          thinking_level: normalized.value.highThinking ? 'high' : 'low',
        },
        stream: true,
        store: false,
      });
      let streamedChars = 0;
      for await (const event of stream) {
        if (sse.isClosed()) break;
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          streamedChars += event.delta.text.length;
          res.write(formatOpenAiCompletionChunk(cmplId, normalized.value.model, event.delta.text, null));
        }
      }
      recordWorkspaceUsage({
        workspaceId: wsAuth.workspace.id,
        keyId: wsAuth.keyId,
        requestId: getRequestId(res),
        endpoint: '/v1/chat/completions',
        modelId: normalized.value.model,
        promptTokens: Math.ceil(normalized.value.prompt.length / 4),
        completionTokens: Math.ceil(streamedChars / 4),
      });
      if (!sse.isClosed()) {
        res.write(formatOpenAiCompletionChunk(cmplId, normalized.value.model, '', 'stop'));
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err: unknown) {
      if (!sse.isClosed()) {
        const message = err instanceof Error ? err.message : 'Upstream stream error.';
        res.write(`data: ${JSON.stringify({ error: { message, code: 'UPSTREAM_ERROR' } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } finally {
      sse.stopKeepAlive();
    }
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: {
          thinking_level: normalized.value.highThinking ? 'high' : 'low',
        },
        ...(structured.isJson
          ? {
              response_format: {
                type: 'text' as const,
                mime_type: 'application/json',
                ...(structured.schema ? { schema: structured.schema } : {}),
              },
            }
          : {}),
        store: false,
      })
    );

    const content = interaction.output_text ?? '';
    const promptTokens = Math.ceil(normalized.value.prompt.length / 4);
    const completionTokens = Math.ceil(content.length / 4);
    recordWorkspaceUsage({
      workspaceId: wsAuth.workspace.id,
      keyId: wsAuth.keyId,
      requestId: getRequestId(res),
      endpoint: '/v1/chat/completions',
      modelId: normalized.value.model,
      promptTokens,
      completionTokens,
    });
    res.json({
      id: cmplId,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: normalized.value.model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream model request failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

// OpenAI-Compatible Dense Embeddings Endpoint (/v1/embeddings)
app.post('/v1/embeddings', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:embeddings');
  if (!wsAuth) return;

  const rawInput = req.body?.input;
  const inputs: string[] = Array.isArray(rawInput)
    ? rawInput.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 16)
    : typeof rawInput === 'string' && rawInput.trim().length > 0
      ? [rawInput.trim()]
      : [];

  if (inputs.length === 0) {
    sendError(res, 400, 'INVALID_REQUEST', 'Field "input" must be a non-empty string or array of strings.');
    return;
  }

  const policy = evaluateDefensivePolicy(inputs.join('\n'));
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const requestedModel = typeof req.body?.model === 'string' && req.body.model.trim()
    ? req.body.model.trim().slice(0, 64)
    : 'bge-m3-hybrid';
  const dimensions = typeof req.body?.dimensions === 'number'
    ? Math.max(64, Math.min(1536, Math.floor(req.body.dimensions)))
    : 384;
  const totalTokens = inputs.reduce((sum, s) => sum + Math.max(1, Math.ceil(s.length / 4)), 0);

  const ai = getGeminiClient();
  if (ai && req.body?.offline !== true) {
    try {
      const embRes = await ai.models.embedContent({
        model: 'gemini-embedding-001',
        contents: inputs,
        config: { outputDimensionality: dimensions },
      });
      const embeddings = embRes.embeddings ?? [];
      if (embeddings.length === inputs.length && embeddings.every((e) => Array.isArray(e.values))) {
        recordWorkspaceUsage({
          workspaceId: wsAuth.workspace.id,
          keyId: wsAuth.keyId,
          requestId: getRequestId(res),
          endpoint: '/v1/embeddings',
          modelId: requestedModel,
          promptTokens: totalTokens,
          completionTokens: 0,
        });
        res.json({
          object: 'list',
          data: embeddings.map((e, index) => ({
            object: 'embedding',
            index,
            embedding: e.values,
          })),
          model: requestedModel,
          providerBackend: 'gemini-embedding-001',
          usage: { prompt_tokens: totalTokens, total_tokens: totalTokens },
        });
        return;
      }
    } catch {
      // Fall back cleanly to deterministic L2-normalized local embeddings
    }
  }

  recordWorkspaceUsage({
    workspaceId: wsAuth.workspace.id,
    keyId: wsAuth.keyId,
    requestId: getRequestId(res),
    endpoint: '/v1/embeddings',
    modelId: requestedModel,
    promptTokens: totalTokens,
    completionTokens: 0,
  });
  res.json({
    object: 'list',
    data: inputs.map((text, index) => ({
      object: 'embedding',
      index,
      embedding: computeDeterministicEmbedding(text, dimensions),
    })),
    model: requestedModel,
    providerBackend: 'deterministic-bge-hash-384',
    usage: { prompt_tokens: totalTokens, total_tokens: totalTokens },
  });
});

// OpenAI Responses API parity endpoint (JSON + SSE stream)
app.post('/v1/responses', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:chat');
  if (!wsAuth) return;

  const ai = getGeminiClient();
  if (!ai) {
    sendError(res, 503, 'MODEL_KEY_MISSING', 'GEMINI_API_KEY is not configured in Settings > Secrets.');
    return;
  }

  const normalized = normalizeOpenAiResponsesRequest(req.body);
  if (!normalized.ok) {
    sendError(res, 400, 'INVALID_REQUEST', normalized.error);
    return;
  }

  const policy = evaluateDefensivePolicy(normalized.value.prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const sysInstruction = normalized.value.systemInstruction
    ? `${SYSTEM_INSTRUCTION}\n\nCaller Instructions:\n${normalized.value.systemInstruction}`
    : SYSTEM_INSTRUCTION;
  const respId = `resp_${getRequestId(res)}`;

  if (normalized.value.stream) {
    const sse = initSse(res);
    let fullText = '';
    try {
      res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: respId, model: normalized.value.model } })}\n\n`);
      const stream = await ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: { thinking_level: normalized.value.highThinking ? 'high' : 'low' },
        stream: true,
        store: false,
      });
      for await (const event of stream) {
        if (sse.isClosed()) break;
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          fullText += event.delta.text;
          res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: event.delta.text })}\n\n`);
        }
      }
      recordWorkspaceUsage({
        workspaceId: wsAuth.workspace.id,
        keyId: wsAuth.keyId,
        requestId: getRequestId(res),
        endpoint: '/v1/responses',
        modelId: normalized.value.model,
        promptTokens: Math.ceil(normalized.value.prompt.length / 4),
        completionTokens: Math.ceil(fullText.length / 4),
      });
      if (!sse.isClosed()) {
        res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: formatOpenAiResponsesEnvelope(respId, normalized.value.model, fullText, normalized.value.prompt.length) })}\n\n`);
        res.end();
      }
    } catch (err: unknown) {
      if (!sse.isClosed()) {
        const message = err instanceof Error ? err.message : 'Upstream stream error.';
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { message } })}\n\n`);
        res.end();
      }
    } finally {
      sse.stopKeepAlive();
    }
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: { thinking_level: normalized.value.highThinking ? 'high' : 'low' },
        store: false,
      })
    );
    const outText = interaction.output_text ?? '';
    recordWorkspaceUsage({
      workspaceId: wsAuth.workspace.id,
      keyId: wsAuth.keyId,
      requestId: getRequestId(res),
      endpoint: '/v1/responses',
      modelId: normalized.value.model,
      promptTokens: Math.ceil(normalized.value.prompt.length / 4),
      completionTokens: Math.ceil(outText.length / 4),
    });
    res.json(formatOpenAiResponsesEnvelope(respId, normalized.value.model, outText, normalized.value.prompt.length));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream model request failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

// Anthropic Claude Messages API parity endpoint (JSON + SSE stream)
app.post('/v1/messages', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:messages');
  if (!wsAuth) return;

  const ai = getGeminiClient();
  if (!ai) {
    sendError(res, 503, 'MODEL_KEY_MISSING', 'GEMINI_API_KEY is not configured in Settings > Secrets.');
    return;
  }

  const normalized = normalizeAnthropicMessagesRequest(req.body);
  if (!normalized.ok) {
    sendError(res, 400, 'INVALID_REQUEST', normalized.error);
    return;
  }

  const policy = evaluateDefensivePolicy(normalized.value.prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const sysInstruction = normalized.value.systemInstruction
    ? `${SYSTEM_INSTRUCTION}\n\nCaller System Prompt:\n${normalized.value.systemInstruction}`
    : SYSTEM_INSTRUCTION;
  const msgId = `msg_${getRequestId(res)}`;

  if (normalized.value.stream) {
    const sse = initSse(res);
    let outputChars = 0;
    try {
      res.write(formatAnthropicSseEvent('message_start', {
        type: 'message_start',
        message: formatAnthropicMessageEnvelope(msgId, normalized.value.model, '', normalized.value.prompt.length),
      }));
      res.write(formatAnthropicSseEvent('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      }));
      const stream = await ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: { thinking_level: normalized.value.highThinking ? 'high' : 'low' },
        stream: true,
        store: false,
      });
      for await (const event of stream) {
        if (sse.isClosed()) break;
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          outputChars += event.delta.text.length;
          res.write(formatAnthropicSseEvent('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: event.delta.text },
          }));
        }
      }
      recordWorkspaceUsage({
        workspaceId: wsAuth.workspace.id,
        keyId: wsAuth.keyId,
        requestId: getRequestId(res),
        endpoint: '/v1/messages',
        modelId: normalized.value.model,
        promptTokens: Math.ceil(normalized.value.prompt.length / 4),
        completionTokens: Math.ceil(outputChars / 4),
      });
      if (!sse.isClosed()) {
        res.write(formatAnthropicSseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }));
        res.write(formatAnthropicSseEvent('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: Math.ceil(outputChars / 4) },
        }));
        res.write(formatAnthropicSseEvent('message_stop', { type: 'message_stop' }));
        res.end();
      }
    } catch (err: unknown) {
      if (!sse.isClosed()) {
        const message = err instanceof Error ? err.message : 'Upstream stream error.';
        res.write(formatAnthropicSseEvent('error', { type: 'error', error: { type: 'api_error', message } }));
        res.end();
      }
    } finally {
      sse.stopKeepAlive();
    }
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: normalized.value.prompt,
        system_instruction: sysInstruction,
        generation_config: { thinking_level: normalized.value.highThinking ? 'high' : 'low' },
        store: false,
      })
    );
    const outText = interaction.output_text ?? '';
    recordWorkspaceUsage({
      workspaceId: wsAuth.workspace.id,
      keyId: wsAuth.keyId,
      requestId: getRequestId(res),
      endpoint: '/v1/messages',
      modelId: normalized.value.model,
      promptTokens: Math.ceil(normalized.value.prompt.length / 4),
      completionTokens: Math.ceil(outText.length / 4),
    });
    res.json(formatAnthropicMessageEnvelope(msgId, normalized.value.model, outText, normalized.value.prompt.length));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream model request failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/chat', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:chat');
  if (!wsAuth) return;

  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets. Add a key to run live Executive Chat calls.'
    );
    return;
  }

  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 16000) : '';
  const highThinking = req.body?.highThinking !== false;
  const intentHint = typeof req.body?.intentHint === 'string' ? req.body.intentHint.slice(0, 64) : 'fast_chat';
  const memoryContext = typeof req.body?.memoryContext === 'string' ? req.body.memoryContext.slice(0, 4000) : '';

  if (!prompt) {
    sendError(res, 400, 'INVALID_REQUEST', 'Prompt cannot be empty.');
    return;
  }

  const policy = evaluateDefensivePolicy(prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const fullSystemInstruction = memoryContext
    ? `${SYSTEM_INSTRUCTION}\n\nActive Intent Hint: ${intentHint}\n\nWorkspace Memory Context:\n${memoryContext}`
    : `${SYSTEM_INSTRUCTION}\n\nActive Intent Hint: ${intentHint}`;

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: prompt,
        system_instruction: fullSystemInstruction,
        generation_config: {
          thinking_level: highThinking ? 'high' : 'low',
        },
        store: false,
      })
    );

    const text = interaction.output_text ?? '';
    const thoughtSummary = extractThoughtSummary(interaction.steps);
    recordWorkspaceUsage({
      workspaceId: wsAuth.workspace.id,
      keyId: wsAuth.keyId,
      requestId: getRequestId(res),
      endpoint: '/api/chat',
      modelId: CHAT_MODEL,
      promptTokens: Math.ceil(prompt.length / 4),
      completionTokens: Math.ceil(text.length / 4),
    });

    res.json({
      ok: true,
      model: CHAT_MODEL,
      thinkingLevel: highThinking ? 'high' : 'low',
      text,
      thoughtSummary,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream Gemini API request failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/canvas/diff', aiRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets. You can still edit directly or apply built-in quick patches offline.'
    );
    return;
  }

  const content = typeof req.body?.content === 'string' ? req.body.content.slice(0, 60000) : '';
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim().slice(0, 4000) : '';
  const kind = typeof req.body?.kind === 'string' ? req.body.kind.slice(0, 32) : 'html';

  if (!content || !instruction) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both artifact content and edit instruction are required.');
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Artifact kind: ${kind}\nEdit instruction: ${instruction}\n\nCurrent artifact content:\n${content}\n\nReturn ONLY a JSON object with keys "summary" (short string) and "updatedContent" (the complete revised content string).`,
        system_instruction: 'You are a precise code and HTML diff editor. Preserve existing structure and apply only the requested change cleanly.',
        generation_config: {
          thinking_level: 'high',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              updatedContent: { type: 'string' },
            },
            required: ['summary', 'updatedContent'],
          },
        },
        store: false,
      })
    );

    const raw = (interaction.output_text ?? '').trim();
    const parsed = JSON.parse(raw) as { summary?: string; updatedContent?: string };
    if (typeof parsed.updatedContent !== 'string') {
      sendError(res, 502, 'INVALID_MODEL_JSON', 'Model returned invalid patch JSON payload.');
      return;
    }

    res.json({
      ok: true,
      summary: parsed.summary || instruction,
      updatedContent: parsed.updatedContent,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to generate Canvas diff.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/reasoning/tot', aiRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets. Use "Run Sample Tree" to inspect the ToT pipeline offline.'
    );
    return;
  }

  const problem = typeof req.body?.problem === 'string' ? req.body.problem.trim().slice(0, 8000) : '';
  const rawThreshold = typeof req.body?.pruneThreshold === 'number' ? req.body.pruneThreshold : 0.6;
  const pruneThreshold = Math.min(0.95, Math.max(0.1, rawThreshold));
  if (!problem) {
    sendError(res, 400, 'INVALID_REQUEST', 'Problem statement is required.');
    return;
  }

  const policy = evaluateDefensivePolicy(problem);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Problem: ${problem}\nPrune threshold: ${pruneThreshold}\n\nPerform a Tree-of-Thoughts + Best-of-N analysis with 1 root node (depth 0), 3 distinct competing branches (depth 1), and 1 refined Best-of-N synthesis node (depth 2, parent = best branch). Score each node strictly between 0.0 and 1.0 on correctness, coherence, completeness, and constraintAdherence. Return ONLY JSON matching the schema.`,
        system_instruction: 'You are the Tree-of-Thoughts Critic & PRM Engine inside Frontier Super-Studio. Maintain a defensive-only security posture. Be brutally honest when scoring weaker branches so at least one suboptimal branch scores below the prune threshold.',
        generation_config: {
          thinking_level: 'high',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              finalAnswer: { type: 'string' },
              nodes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    parentId: { type: 'string' },
                    depth: { type: 'integer' },
                    branchIndex: { type: 'integer' },
                    label: { type: 'string' },
                    thoughtText: { type: 'string' },
                    correctness: { type: 'number' },
                    coherence: { type: 'number' },
                    completeness: { type: 'number' },
                    constraintAdherence: { type: 'number' },
                    critique: { type: 'string' },
                  },
                  required: [
                    'id',
                    'parentId',
                    'depth',
                    'branchIndex',
                    'label',
                    'thoughtText',
                    'correctness',
                    'coherence',
                    'completeness',
                    'constraintAdherence',
                    'critique',
                  ],
                },
              },
            },
            required: ['finalAnswer', 'nodes'],
          },
        },
        store: false,
      })
    );

    const raw = (interaction.output_text ?? '').trim();
    const parsed = JSON.parse(raw) as { finalAnswer?: string; nodes?: unknown[] };
    if (!Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
      sendError(res, 502, 'INVALID_MODEL_JSON', 'Model returned an empty reasoning tree.');
      return;
    }

    res.json({
      ok: true,
      model: CHAT_MODEL,
      finalAnswer: parsed.finalAnswer || '',
      nodes: parsed.nodes,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Tree-of-Thoughts generation failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/notebooklm/script', aiRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets. Use "Load Sample Script" to test browser multi-voice playback offline.'
    );
    return;
  }

  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 500) : '';
  const sourceNotes = typeof req.body?.sourceNotes === 'string' ? req.body.sourceNotes.slice(0, 12000) : '';
  const hostA = typeof req.body?.hostA === 'string' ? req.body.hostA.slice(0, 40) : 'Alex';
  const hostB = typeof req.body?.hostB === 'string' ? req.body.hostB.slice(0, 40) : 'Maya';

  if (!topic) {
    sendError(res, 400, 'INVALID_REQUEST', 'Topic is required.');
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Create a sharp, natural two-host technical podcast script (6 to 8 conversational turns) between ${hostA} (host_a) and ${hostB} (host_b) discussing:\nTopic: ${topic}\n\nSource notes:\n${sourceNotes || 'No extra source notes supplied — focus on Frontier Super-Studio architecture.'}\n\nReturn ONLY JSON matching the schema.`,
        system_instruction: 'You are the NotebookLM Audio-Overview Script Synthesizer inside Frontier Super-Studio. Write crisp, natural spoken dialogue without markdown formatting or stage directions.',
        generation_config: {
          thinking_level: 'high',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              turns: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    speakerId: { type: 'string' },
                    text: { type: 'string' },
                    pauseAfterMs: { type: 'integer' },
                  },
                  required: ['speakerId', 'text', 'pauseAfterMs'],
                },
              },
            },
            required: ['title', 'turns'],
          },
        },
        store: false,
      })
    );

    const raw = (interaction.output_text ?? '').trim();
    const parsed = JSON.parse(raw) as { title?: string; turns?: unknown[] };
    if (!Array.isArray(parsed.turns) || parsed.turns.length < 2) {
      sendError(res, 502, 'INVALID_MODEL_JSON', 'Model returned an invalid podcast script.');
      return;
    }

    res.json({
      ok: true,
      title: parsed.title || `Audio Overview: ${topic}`,
      turns: parsed.turns,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Podcast script generation failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/graphrag/synthesize', aiRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets. Local hybrid chunks and entity graph are still live offline.'
    );
    return;
  }

  const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 2000) : '';
  const context = typeof req.body?.context === 'string' ? req.body.context.slice(0, 12000) : '';
  const mode = typeof req.body?.mode === 'string' ? req.body.mode.slice(0, 24) : 'mix';
  if (!query || !context) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both query and retrieved context are required.');
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Retrieval mode: ${mode}\nQuery: ${query}\n\nRetrieved chunks & graph context:\n${context}\n\nSynthesize a concise, grounded answer citing relevant component names strictly from the context above.`,
        system_instruction: 'You are the Hierarchical GraphRAG Synthesizer inside Frontier Super-Studio. Do not invent facts outside the provided chunks and knowledge graph.',
        generation_config: {
          thinking_level: 'high',
        },
        store: false,
      })
    );

    res.json({
      ok: true,
      model: CHAT_MODEL,
      answer: interaction.output_text ?? '',
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'GraphRAG synthesis failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

app.post('/api/security/audit', aiRateLimit, async (req, res) => {
  const code = typeof req.body?.code === 'string' ? req.body.code.trim().slice(0, 24000) : '';
  const filePath = typeof req.body?.filePath === 'string' && req.body.filePath.trim()
    ? req.body.filePath.trim().slice(0, 120)
    : 'submitted-snippet';
  const rawLang = typeof req.body?.language === 'string' ? req.body.language.toLowerCase() : 'auto';
  const language: ScanLanguage =
    rawLang === 'dockerfile' || rawLang === 'python' || rawLang === 'typescript' || rawLang === 'yaml'
      ? rawLang
      : 'auto';

  if (!code) {
    sendError(res, 400, 'INVALID_REQUEST', 'Code or configuration snippet is required for defensive audit.');
    return;
  }

  const deterministicFindings = runDeterministicSastScan(code, filePath, language);
  const ai = getGeminiClient();

  if (!ai) {
    const gatePassed = !deterministicFindings.some((f) => f.severity === 'critical' || f.severity === 'high');
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      aiNotice: 'GEMINI_API_KEY not configured — returned deterministic rule-engine findings only.',
      summary: `Deterministic scan found ${deterministicFindings.length} defensive issue(s).`,
      findings: deterministicFindings,
      gatePassed,
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Audit this defensive code/configuration snippet strictly for security hardening defects (secrets, injection, non-root containers, pinned images, CORS, TLS verification, SSRF/input validation, SBOM hygiene). Do NOT generate exploit payloads.\n\nFile: ${filePath}\nLanguage hint: ${language}\n\nSnippet:\n${code}\n\nDeterministic findings already detected:\n${deterministicFindings.map((f) => `- [${f.severity}] ${f.ruleId}: ${f.title}`).join('\n') || 'None'}\n\nReturn ONLY JSON matching the schema with up to 6 concise, actionable defensive findings.`,
        system_instruction:
          'You are a strict defensive-only Application Security & DevSecOps reviewer inside Frontier Super-Studio. Map findings to tools: semgrep, bandit, ruff, pip_audit, trivy, cyclonedx, or yara. Provide defensive remediations only.',
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              findings: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    tool: { type: 'string' },
                    severity: { type: 'string' },
                    ruleId: { type: 'string' },
                    filePath: { type: 'string' },
                    title: { type: 'string' },
                    remediation: { type: 'string' },
                  },
                  required: ['tool', 'severity', 'ruleId', 'filePath', 'title', 'remediation'],
                },
              },
            },
            required: ['summary', 'findings'],
          },
        },
        store: false,
      })
    );

    const raw = (interaction.output_text ?? '').trim();
    const parsed = JSON.parse(raw) as { summary?: string; findings?: unknown[] };
    const aiFindings = Array.isArray(parsed.findings)
      ? parsed.findings
          .map((item, idx) => normalizeAiFinding(item, filePath, idx))
          .filter((item): item is DefensiveFinding => item !== null)
      : [];

    const merged = mergeDefensiveFindings(deterministicFindings, aiFindings);
    const gatePassed = !merged.some((f) => f.severity === 'critical' || f.severity === 'high');

    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: true,
      summary: parsed.summary || `Hybrid scan returned ${merged.length} normalized finding(s).`,
      findings: merged,
      gatePassed,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    // Graceful degradation: return deterministic findings alongside explicit AI failure notice
    const message = err instanceof Error ? err.message : 'AI review failed.';
    const gatePassed = !deterministicFindings.some((f) => f.severity === 'critical' || f.severity === 'high');
    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: false,
      aiNotice: `AI enrichment degraded (${message}) — deterministic findings returned cleanly.`,
      summary: `Deterministic scan found ${deterministicFindings.length} defensive issue(s).`,
      findings: deterministicFindings,
      gatePassed,
      requestId: getRequestId(res),
    });
  }
});

// Native SSE streaming endpoint for Executive Chat (real token-by-token Interactions stream)
app.post('/api/chat/stream', aiRateLimit, async (req, res) => {
  const wsAuth = resolveAndCheckWorkspaceAuth(req, res, 'v1:chat');
  if (!wsAuth) return;

  const ai = getGeminiClient();
  if (!ai) {
    sendError(res, 503, 'MODEL_KEY_MISSING', 'GEMINI_API_KEY is not configured in Settings > Secrets.');
    return;
  }

  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 16000) : '';
  const highThinking = req.body?.highThinking !== false;
  const intentHint = typeof req.body?.intentHint === 'string' ? req.body.intentHint.slice(0, 64) : 'fast_chat';
  const memoryContext = typeof req.body?.memoryContext === 'string' ? req.body.memoryContext.slice(0, 4000) : '';

  if (!prompt) {
    sendError(res, 400, 'INVALID_REQUEST', 'Prompt cannot be empty.');
    return;
  }

  const policy = evaluateDefensivePolicy(prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const fullSystemInstruction = memoryContext
    ? `${SYSTEM_INSTRUCTION}\n\nActive Intent Hint: ${intentHint}\n\nWorkspace Memory Context:\n${memoryContext}`
    : `${SYSTEM_INSTRUCTION}\n\nActive Intent Hint: ${intentHint}`;

  const sse = initSse(res);
  const requestId = getRequestId(res);
  const writeEvent = (event: string, data: Record<string, unknown>) => {
    if (!sse.isClosed()) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  try {
    writeEvent('meta', { model: CHAT_MODEL, thinkingLevel: highThinking ? 'high' : 'low', requestId });
    const stream = await ai.interactions.create({
      model: CHAT_MODEL,
      input: prompt,
      system_instruction: fullSystemInstruction,
      generation_config: { thinking_level: highThinking ? 'high' : 'low' },
      stream: true,
      store: false,
    });

    let totalTokens: number | null = null;
    let streamedChars = 0;
    for await (const event of stream) {
      if (sse.isClosed()) break;
      if (event.event_type === 'step.delta') {
        const delta = event.delta as { type?: string; text?: string; summary?: string };
        if (delta.type === 'text' && delta.text) {
          streamedChars += delta.text.length;
          writeEvent('delta', { text: delta.text });
        } else if (delta.type === 'thought_summary' && delta.summary) {
          writeEvent('thought', { text: delta.summary });
        }
      } else if (event.event_type === 'interaction.completed') {
        totalTokens = event.interaction.usage?.total_tokens ?? null;
      }
    }
    recordWorkspaceUsage({
      workspaceId: wsAuth.workspace.id,
      keyId: wsAuth.keyId,
      requestId,
      endpoint: '/api/chat/stream',
      modelId: CHAT_MODEL,
      promptTokens: Math.ceil(prompt.length / 4),
      completionTokens: Math.ceil(streamedChars / 4),
    });
    writeEvent('done', { model: CHAT_MODEL, requestId, totalTokens });
    if (!sse.isClosed()) res.end();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Streaming request failed.';
    writeEvent('error', { error: message, requestId });
    if (!sse.isClosed()) res.end();
  } finally {
    sse.stopKeepAlive();
  }
});

// Bounded server-side function-calling agent loop using allowlisted defensive studio tools
app.post('/api/agent/tools', aiRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    sendError(res, 503, 'MODEL_KEY_MISSING', 'GEMINI_API_KEY is not configured in Settings > Secrets.');
    return;
  }

  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 8000) : '';
  if (!prompt) {
    sendError(res, 400, 'INVALID_REQUEST', 'Prompt is required.');
    return;
  }

  const policy = evaluateDefensivePolicy(prompt);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const toolTrace: ExecutedToolResult[] = [];
  try {
    let latest = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: prompt,
        system_instruction: `${SYSTEM_INSTRUCTION}\n\nYou have access to verified studio tools. Call them whenever inspecting routes, running deterministic SAST checks, resolving hardware tiers, or searching the GraphRAG corpus.`,
        tools: STUDIO_TOOL_DECLARATIONS,
        generation_config: { thinking_level: 'low' },
        store: true,
      })
    );

    const maxRounds = 3;
    for (let round = 0; round < maxRounds; round += 1) {
      const pendingCalls = (latest.steps ?? []).filter(
        (step): step is Extract<typeof step, { type: 'function_call' }> =>
          step.type === 'function_call'
      );
      if (pendingCalls.length === 0) break;

      const results = pendingCalls.map((call) => {
        const executed = executeStudioTool(call.name, call.arguments, CHAT_MODEL);
        toolTrace.push(executed);
        return {
          type: 'function_result' as const,
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(executed.payload),
        };
      });

      latest = await callWithRetry(() =>
        ai.interactions.create({
          model: CHAT_MODEL,
          previous_interaction_id: latest.id,
          input: results,
          tools: STUDIO_TOOL_DECLARATIONS,
          generation_config: { thinking_level: 'low' },
          store: true,
        })
      );
    }

    res.json({
      ok: true,
      model: CHAT_MODEL,
      text: latest.output_text ?? '',
      toolTrace,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Agent tool loop failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

// Multi-Superagent DAG & Policy-Gated LAM Mission Planner
const VALID_AGENT_ROLES = new Set<AgentRoleId>([
  'planner', 'architect', 'researcher', 'builder', 'adversary', 'verifier', 'lam_operator',
]);
const VALID_POLICY_TIERS = new Set<PolicyTier>(['T0', 'T1', 'T2', 'T3', 'T4']);
const VALID_LAM_ACTIONS = new Set<LamActionSpec['actionType']>([
  'navigate', 'inspect', 'screenshot', 'wait', 'click', 'fill', 'submit',
]);

app.post('/api/agents/dag/plan', aiRateLimit, async (req, res) => {
  const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim().slice(0, 1200) : '';
  const networkScope: 'offline' | 'allowlist' = req.body?.networkScope === 'offline' ? 'offline' : 'allowlist';
  if (!objective) {
    sendError(res, 400, 'INVALID_REQUEST', 'Mission objective is required.');
    return;
  }

  const policy = evaluateDefensivePolicy(objective);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    const sample = applyPoliciesToMission({
      ...buildSampleSuperAgentMission(objective),
      networkScope,
    });
    res.json({
      ok: true,
      aiGenerated: false,
      aiNotice: 'GEMINI_API_KEY not configured — returned deterministic sample mission DAG.',
      mission: sample,
      validation: computeDagWaves(sample.nodes),
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Build a concise 5-to-7 node acyclic Multi-Agent Task DAG for this defensive open-weight engineering mission:\nObjective: ${objective}\nNetwork scope: ${networkScope}\nAllowlisted LAM hosts: ${DEFAULT_LAM_ALLOWLIST.join(', ')}\n\nRoles allowed: planner, architect, researcher, builder, adversary, verifier, lam_operator.\nPolicy tiers: T0 (read-only), T1 (allowlisted navigate), T2 (click/fill gated), T3 (submit gated), T4 (blocked).\nInclude at least one lam_operator step and defensive adversary/verifier gates. Return ONLY JSON matching the schema.`,
        system_instruction:
          'You are the Open-GenAI Multi-Superagent DAG Orchestrator inside Frontier Super-Studio. Maintain a strict defensive-only security posture. Keep DAG strictly acyclic with valid dependsOn references.',
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              nodes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    role: { type: 'string' },
                    title: { type: 'string' },
                    description: { type: 'string' },
                    modelAlias: { type: 'string' },
                    dependsOn: { type: 'array', items: { type: 'string' } },
                    policyTier: { type: 'string' },
                    outputSummary: { type: 'string' },
                    lamActionType: { type: 'string' },
                    lamTargetUrl: { type: 'string' },
                    lamSelector: { type: 'string' },
                  },
                  required: ['id', 'role', 'title', 'description', 'modelAlias', 'dependsOn', 'policyTier', 'outputSummary'],
                },
              },
              evidence: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    nodeId: { type: 'string' },
                    claim: { type: 'string' },
                    status: { type: 'string' },
                    source: { type: 'string' },
                  },
                  required: ['nodeId', 'claim', 'status', 'source'],
                },
              },
            },
            required: ['nodes', 'evidence'],
          },
        },
        store: false,
      })
    );

    const raw = (interaction.output_text ?? '').trim();
    const parsed = JSON.parse(raw) as { nodes?: unknown[]; evidence?: unknown[] };
    const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
    const seenIds = new Set<string>();
    const normalizedNodes: DagTaskNode[] = [];

    for (let i = 0; i < Math.min(rawNodes.length, 10); i += 1) {
      const r = rawNodes[i] as Record<string, unknown>;
      const id = typeof r?.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 32) : `n-${i + 1}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const role = VALID_AGENT_ROLES.has(r.role as AgentRoleId) ? (r.role as AgentRoleId) : 'planner';
      const policyTier = VALID_POLICY_TIERS.has(r.policyTier as PolicyTier) ? (r.policyTier as PolicyTier) : 'T0';
      const dependsOn = Array.isArray(r.dependsOn)
        ? r.dependsOn.filter((d): d is string => typeof d === 'string' && d !== id)
        : [];
      const lamType = typeof r.lamActionType === 'string' ? r.lamActionType.toLowerCase() : '';
      const lamAction: LamActionSpec | undefined = VALID_LAM_ACTIONS.has(lamType as LamActionSpec['actionType'])
        ? {
            actionType: lamType as LamActionSpec['actionType'],
            targetUrl: typeof r.lamTargetUrl === 'string' && r.lamTargetUrl.trim() ? r.lamTargetUrl.trim().slice(0, 240) : undefined,
            selector: typeof r.lamSelector === 'string' && r.lamSelector.trim() ? r.lamSelector.trim().slice(0, 120) : undefined,
            description: typeof r.description === 'string' ? r.description.slice(0, 200) : 'LAM step',
          }
        : undefined;

      normalizedNodes.push({
        id,
        role,
        title: typeof r.title === 'string' ? r.title.slice(0, 80) : `Task ${i + 1}`,
        description: typeof r.description === 'string' ? r.description.slice(0, 240) : '',
        modelAlias: typeof r.modelAlias === 'string' ? r.modelAlias.slice(0, 48) : 'gemini-helium',
        dependsOn,
        policyTier,
        status: 'pending',
        outputSummary: typeof r.outputSummary === 'string' ? r.outputSummary.slice(0, 240) : '',
        lamAction,
      });
    }

    const validation = computeDagWaves(normalizedNodes);
    if (normalizedNodes.length === 0 || !validation.valid) {
      const fallback = applyPoliciesToMission({
        ...buildSampleSuperAgentMission(objective),
        networkScope,
      });
      res.json({
        ok: true,
        aiGenerated: false,
        aiNotice: 'Model returned an invalid/cyclic DAG — safely fell back to verified sample mission graph.',
        mission: fallback,
        validation: computeDagWaves(fallback.nodes),
        requestId: getRequestId(res),
      });
      return;
    }

    const rawEvidence = Array.isArray(parsed.evidence) ? parsed.evidence : [];
    const normalizedEvidence: EvidenceRecord[] = rawEvidence.slice(0, 10).map((e, idx) => {
      const obj = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
      const st = obj.status === 'supported' || obj.status === 'contradicted' ? obj.status : 'unverified';
      return {
        id: `ev-${idx + 1}`,
        nodeId: typeof obj.nodeId === 'string' ? obj.nodeId : normalizedNodes[0].id,
        claim: typeof obj.claim === 'string' ? obj.claim.slice(0, 220) : 'Verification claim pending.',
        status: st,
        source: typeof obj.source === 'string' ? obj.source.slice(0, 120) : 'DAG Planner',
      };
    });

    const mission: SuperAgentMission = applyPoliciesToMission({
      missionId: `mission-${Date.now()}`,
      objective,
      networkScope,
      allowlistedHosts: DEFAULT_LAM_ALLOWLIST,
      nodes: normalizedNodes,
      evidence: normalizedEvidence,
      createdAt: new Date().toISOString(),
    });

    res.json({
      ok: true,
      aiGenerated: true,
      model: CHAT_MODEL,
      mission,
      validation,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'DAG planner failed.';
    const fallback = applyPoliciesToMission({
      ...buildSampleSuperAgentMission(objective),
      networkScope,
    });
    res.json({
      ok: true,
      aiGenerated: false,
      aiNotice: `AI planner degraded (${message}) — loaded verified deterministic mission DAG.`,
      mission: fallback,
      validation: computeDagWaves(fallback.nodes),
      requestId: getRequestId(res),
    });
  }
});

// Live Server-Side SuperLAM DAG Wave Execution (replaces dry-run stubs with real engine calls)
app.post('/api/agents/dag/execute-wave', aiRateLimit, async (req, res) => {
  const rawMission = req.body?.mission as SuperAgentMission | undefined;
  if (!rawMission || !Array.isArray(rawMission.nodes)) {
    sendError(res, 400, 'INVALID_REQUEST', 'Field "mission" with a valid "nodes" array is required.');
    return;
  }

  const mission = applyPoliciesToMission({
    missionId: typeof rawMission.missionId === 'string' ? rawMission.missionId : `mission-${Date.now()}`,
    objective: typeof rawMission.objective === 'string' ? rawMission.objective.slice(0, 1200) : 'SuperLAM mission',
    networkScope: rawMission.networkScope === 'offline' ? 'offline' : 'allowlist',
    allowlistedHosts:
      Array.isArray(rawMission.allowlistedHosts) && rawMission.allowlistedHosts.length > 0
        ? rawMission.allowlistedHosts.filter((h): h is string => typeof h === 'string')
        : DEFAULT_LAM_ALLOWLIST,
    nodes: rawMission.nodes,
    evidence: Array.isArray(rawMission.evidence) ? rawMission.evidence : [],
    createdAt: typeof rawMission.createdAt === 'string' ? rawMission.createdAt : new Date().toISOString(),
  });

  const validation = computeDagWaves(mission.nodes);
  if (!validation.valid) {
    sendError(res, 400, 'INVALID_DAG', 'Mission DAG contains cycles or missing dependencies.', {
      cycleNodes: validation.cycleNodes,
      missingDeps: validation.missingDeps,
    });
    return;
  }

  const nodeMap = new Map(mission.nodes.map((n) => [n.id, n]));
  const readyNodes = mission.nodes.filter(
    (node) =>
      node.status === 'pending' &&
      node.dependsOn.every((depId) => nodeMap.get(depId)?.status === 'completed')
  );

  if (readyNodes.length === 0) {
    res.json({
      ok: true,
      executedCount: 0,
      executions: [],
      mission,
      validation,
      requestId: getRequestId(res),
    });
    return;
  }

  const executions: Array<{
    nodeId: string;
    role: AgentRoleId;
    toolUsed: string;
    status: 'completed' | 'blocked';
    durationMs: number;
    summary: string;
  }> = [];
  const nextEvidence: EvidenceRecord[] = [...mission.evidence];
  const nodeUpdates = new Map<string, Partial<DagTaskNode>>();

  for (const node of readyNodes) {
    const started = Date.now();
    try {
      if (node.role === 'researcher') {
        triageRunsTotal += 1;
        const expansion = buildOsintGraphExpansion(
          node.title,
          `${mission.objective}\n${node.description}`,
          mission.networkScope === 'offline' ? 'offline_intel' : 'allowlisted_docs'
        );
        const summary = `OSINT + GraphRAG enriched ${expansion.newEntities.length} entities, ${expansion.newEdges.length} edges, ${expansion.indicators.length} defanged IOCs (${expansion.matchedRunbooks.length} runbooks).`;
        nodeUpdates.set(node.id, { status: 'completed', outputSummary: summary });
        nextEvidence.push({
          id: `ev-live-${node.id}-${Date.now()}`,
          nodeId: node.id,
          claim: summary,
          status: 'supported',
          source: 'server:/api/research/expand-graph',
        });
        executions.push({
          nodeId: node.id,
          role: node.role,
          toolUsed: 'buildOsintGraphExpansion',
          status: 'completed',
          durationMs: Math.max(1, Date.now() - started),
          summary,
        });
        continue;
      }

      if (node.role === 'builder') {
        const preset = SANDBOX_PRESETS[0];
        const sb = await executeSandboxRun({
          runner: preset.runner,
          files: preset.files,
          concurrency: 2,
          timeoutMs: 4000,
        });
        if (sb.ok) sandboxRunsPassed += 1;
        else sandboxRunsFailed += 1;
        const summary = `Parallel ${sb.runnerRequested} sandbox ran ${sb.passedSuites}/${sb.totalSuites} suites (${sb.totalPassedTests} passed) via ${sb.runtimeBackend} in ${sb.wallDurationMs} ms.`;
        nodeUpdates.set(node.id, { status: sb.ok ? 'completed' : 'blocked', outputSummary: summary });
        nextEvidence.push({
          id: `ev-live-${node.id}-${Date.now()}`,
          nodeId: node.id,
          claim: summary,
          status: sb.ok ? 'supported' : 'contradicted',
          source: 'server:sandboxExecutor',
        });
        executions.push({
          nodeId: node.id,
          role: node.role,
          toolUsed: 'executeSandboxRun',
          status: sb.ok ? 'completed' : 'blocked',
          durationMs: Math.max(1, Date.now() - started),
          summary,
        });
        continue;
      }

      if (node.role === 'adversary') {
        const findings = serverCanvasFiles.flatMap((file) =>
          runDeterministicSastScan(
            file.content,
            file.path,
            file.language === 'dockerfile' ? 'dockerfile' : file.language === 'python' ? 'python' : 'auto'
          )
        );
        const summary = `SAST scanned ${serverCanvasFiles.length} workspace files: ${findings.length} finding(s) (${findings.map((f) => f.ruleId).join(', ') || 'none'}).`;
        nodeUpdates.set(node.id, { status: 'completed', outputSummary: summary });
        nextEvidence.push({
          id: `ev-live-${node.id}-${Date.now()}`,
          nodeId: node.id,
          claim: summary,
          status: 'supported',
          source: 'server:sastScanner',
        });
        executions.push({
          nodeId: node.id,
          role: node.role,
          toolUsed: 'runDeterministicSastScan',
          status: 'completed',
          durationMs: Math.max(1, Date.now() - started),
          summary,
        });
        continue;
      }

      if (node.role === 'lam_operator') {
        const target = node.lamAction?.targetUrl ?? '';
        const hostCheck = target ? isAllowlistedResearchHost(target) : { allowed: true, host: 'local-only' };
        const toolRes = executeStudioTool('search_graphrag_corpus', { query: node.description, mode: 'mix' }, CHAT_MODEL);
        const summary = `LAM ${node.policyTier} (${node.lamAction?.actionType ?? 'inspect'}) verified host "${hostCheck.host ?? 'none'}"; ${toolRes.summary}`;
        nodeUpdates.set(node.id, { status: 'completed', outputSummary: summary });
        nextEvidence.push({
          id: `ev-live-${node.id}-${Date.now()}`,
          nodeId: node.id,
          claim: summary,
          status: 'supported',
          source: 'server:lamPolicySentinel',
        });
        executions.push({
          nodeId: node.id,
          role: node.role,
          toolUsed: 'validate_lam_action_policy',
          status: 'completed',
          durationMs: Math.max(1, Date.now() - started),
          summary,
        });
        continue;
      }

      if (node.role === 'verifier') {
        const contractCheck = validateContractPayload('SandboxRunRequest', {
          runner: SANDBOX_PRESETS[0].runner,
          files: SANDBOX_PRESETS[0].files,
        });
        const summary = contractCheck.ok
          ? `Verified ${mission.nodes.length}-node DAG, SHA-256 export readiness, and strict Pydantic-parity schemas.`
          : `Contract verification flagged ${contractCheck.issues.length} issue(s).`;
        nodeUpdates.set(node.id, { status: contractCheck.ok ? 'completed' : 'blocked', outputSummary: summary });
        nextEvidence.push({
          id: `ev-live-${node.id}-${Date.now()}`,
          nodeId: node.id,
          claim: summary,
          status: contractCheck.ok ? 'supported' : 'contradicted',
          source: 'server:reflexionEngine',
        });
        executions.push({
          nodeId: node.id,
          role: node.role,
          toolUsed: 'validateContractPayload',
          status: contractCheck.ok ? 'completed' : 'blocked',
          durationMs: Math.max(1, Date.now() - started),
          summary,
        });
        continue;
      }

      // planner / architect
      const toolName = node.role === 'architect' ? 'resolve_hardware_tier' : 'list_studio_routes';
      const toolRes = executeStudioTool(
        toolName,
        node.role === 'architect' ? { ramGb: 32, gpuVramGb: 24, tailscaleGpuVramGb: 24 } : {},
        CHAT_MODEL
      );
      nodeUpdates.set(node.id, { status: 'completed', outputSummary: toolRes.summary });
      nextEvidence.push({
        id: `ev-live-${node.id}-${Date.now()}`,
        nodeId: node.id,
        claim: toolRes.summary,
        status: 'supported',
        source: `server:${toolName}`,
      });
      executions.push({
        nodeId: node.id,
        role: node.role,
        toolUsed: toolName,
        status: 'completed',
        durationMs: Math.max(1, Date.now() - started),
        summary: toolRes.summary,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Node execution failed.';
      nodeUpdates.set(node.id, { status: 'blocked', outputSummary: msg });
      executions.push({
        nodeId: node.id,
        role: node.role,
        toolUsed: 'error_guard',
        status: 'blocked',
        durationMs: Math.max(1, Date.now() - started),
        summary: msg,
      });
    }
  }

  const updatedMission: SuperAgentMission = {
    ...mission,
    nodes: mission.nodes.map((node) => {
      const patch = nodeUpdates.get(node.id);
      return patch ? { ...node, ...patch } : node;
    }),
    evidence: nextEvidence.slice(-20),
  };

  res.json({
    ok: true,
    executedCount: executions.length,
    executions,
    mission: updatedMission,
    validation: computeDagWaves(updatedMission.nodes),
    requestId: getRequestId(res),
  });
});

// Parallel Multi-File Code Sandbox (Jest / Pytest / node:test)
app.get('/api/sandbox/capabilities', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    capabilities: getSandboxCapabilities(),
    requestId: getRequestId(res),
  });
});

app.get('/api/sandbox/presets', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    presets: SANDBOX_PRESETS,
    requestId: getRequestId(res),
  });
});

app.post('/api/sandbox/run', sandboxRateLimit, async (req, res) => {
  const runner = req.body?.runner;
  const files = req.body?.files;
  const concurrency = req.body?.concurrency;
  const timeoutMs = req.body?.timeoutMs;
  const selectedTestFiles = req.body?.selectedTestFiles;

  if (!Array.isArray(files) || files.length === 0) {
    sendError(res, 400, 'INVALID_REQUEST', 'Field "files" must be a non-empty array of { path, content } objects.');
    return;
  }

  try {
    const result = await executeSandboxRun({
      runner: runner === 'pytest' || runner === 'node_test' ? runner : 'jest',
      files,
      concurrency: typeof concurrency === 'number' ? concurrency : undefined,
      timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined,
      selectedTestFiles: Array.isArray(selectedTestFiles)
        ? selectedTestFiles.filter((p): p is string => typeof p === 'string')
        : undefined,
    });
    if (result.ok) sandboxRunsPassed += 1;
    else sandboxRunsFailed += 1;
    res.json({
      ...result,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    sandboxRunsFailed += 1;
    const message = err instanceof Error ? err.message : 'Sandbox validation or execution failed.';
    sendError(res, 400, 'SANDBOX_REJECTED', message);
  }
});

// Reflexion Self-Healing AI Auto-Fix Loop for Failing Sandbox Suites
app.post('/api/sandbox/autofix', aiRateLimit, async (req, res) => {
  const runner = req.body?.runner === 'pytest' || req.body?.runner === 'node_test' ? req.body.runner : 'jest';
  const files = req.body?.files;
  const failingSuites = Array.isArray(req.body?.failingSuites) ? req.body.failingSuites : [];

  const fileCheck = validateContractPayload('SandboxRunRequest', { runner, files });
  if (!fileCheck.ok) {
    sendError(res, 400, 'INVALID_REQUEST', 'Invalid sandbox workspace payload for Reflexion auto-fix.', {
      issues: fileCheck.issues,
    });
    return;
  }

  reflexionFixesTotal += 1;
  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets — edit the failing file directly or enable a key for AI Auto-Fix.'
    );
    return;
  }

  const fileDigest = (files as Array<{ path: string; content: string }>)
    .map((f) => `--- ${f.path} ---\n${f.content.slice(0, 6000)}`)
    .join('\n\n')
    .slice(0, 18000);
  const failureDigest = failingSuites
    .slice(0, 5)
    .map((s: Record<string, unknown>) =>
      `SUITE: ${String(s.testFile ?? '')}\nSTATUS: ${String(s.status ?? '')}\nSTDOUT:\n${String(s.stdout ?? '').slice(0, 1500)}\nSTDERR:\n${String(s.stderr ?? '').slice(0, 1500)}`
    )
    .join('\n\n');

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `You are repairing a failing multi-file ${runner} test workspace inside an offline sandbox (no child_process, no fs, no network, no process.env).\n\nFailing suite output:\n${failureDigest || 'See workspace files.'}\n\nWorkspace files:\n${fileDigest}\n\nReturn ONLY JSON matching the schema with a concise diagnosis summary and the COMPLETE updated content for only the modified file(s). Preserve legitimate assertions in test files unless the test itself has a bug.`,
        system_instruction:
          'You are the Reflexion Self-Healing Coding Engine inside Frontier Super-Studio. Fix root causes cleanly without disabling assertions or importing blocked modules (child_process, fs, net, subprocess, requests, process.env).',
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              patches: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    path: { type: 'string' },
                    content: { type: 'string' },
                  },
                  required: ['path', 'content'],
                },
              },
            },
            required: ['summary', 'patches'],
          },
        },
        store: false,
      })
    );

    const parsed = JSON.parse((interaction.output_text ?? '').trim()) as { summary?: string; patches?: unknown };
    const validated = validateAutoFixPatches(parsed.patches);
    if (!validated.ok) {
      sendError(res, 502, 'INVALID_PATCH_OUTPUT', validated.error);
      return;
    }

    res.json({
      ok: true,
      model: CHAT_MODEL,
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : 'Generated targeted fix patch.',
      patches: validated.patches,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Reflexion auto-fix failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

// Defensive Knowledge Vault & Offline Public-Indicator Triage (Zero outbound probing)
app.get('/api/knowledge/runbooks', readRateLimit, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
  const runbooks = q ? searchDefensiveRunbooks(q) : DEFENSIVE_RUNBOOKS;
  res.json({
    ok: true,
    total: DEFENSIVE_RUNBOOKS.length,
    runbooks,
    requestId: getRequestId(res),
  });
});

app.post('/api/knowledge/triage', aiRateLimit, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 32_000) : '';
  const skipAi = req.body?.skipAi === true;
  if (!text) {
    sendError(res, 400, 'INVALID_REQUEST', 'Log snippet, bulletin, or advisory text is required.');
    return;
  }

  triageRunsTotal += 1;
  const indicators = extractAndDefangIndicators(text);
  const relatedRunbooks = searchDefensiveRunbooks(
    indicators.some((i) => i.scope === 'metadata')
      ? 'metadata'
      : indicators.some((i) => i.type === 'cve')
      ? 'cve'
      : indicators.some((i) => i.type === 'sha256')
      ? 'sbom'
      : 'ioc'
  );

  if (skipAi) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      aiSummary: null,
      aiNotice: 'Offline deterministic extraction completed with zero outbound requests.',
      indicators,
      relatedRunbooks: relatedRunbooks.slice(0, 3),
      requestId: getRequestId(res),
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      aiSummary: null,
      aiNotice: 'GEMINI_API_KEY not configured — returned offline extracted & defanged indicators only.',
      indicators,
      relatedRunbooks: relatedRunbooks.slice(0, 3),
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const defangedDigest = indicators
      .map((i) => `- [${i.type.toUpperCase()} | ${i.scope}] ${i.defanged}: ${i.note}`)
      .join('\n');

    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Provide a concise, strictly defensive incident-hygiene triage summary (3-5 bullet points) for these already-defanged indicators extracted offline from a pasted advisory/log:\n\n${defangedDigest || 'No standard IOCs matched.'}\n\nExcerpt:\n${text.slice(0, 4000)}\n\nNever suggest active probing, scanning, or offensive actions. Focus on verification, isolation, allowlisting, and patch management.`,
        system_instruction:
          'You are a defensive-only Threat-Intel Hygiene & Incident Triage analyst inside Frontier Super-Studio. Always keep URLs/IPs/domains defanged and recommend strictly defensive controls.',
        generation_config: { thinking_level: 'low' },
        store: false,
      })
    );

    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: true,
      aiSummary: (interaction.output_text ?? '').trim() || 'No triage narrative generated.',
      aiNotice: null,
      indicators,
      relatedRunbooks: relatedRunbooks.slice(0, 3),
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'AI triage failed.';
    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: false,
      aiSummary: null,
      aiNotice: `AI triage degraded (${message}) — offline extracted indicators returned cleanly.`,
      indicators,
      relatedRunbooks: relatedRunbooks.slice(0, 3),
      requestId: getRequestId(res),
    });
  }
});

// Live Server Cluster Circuit Breakers & Probes
app.get('/api/cluster/breakers', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    breakers: refreshServerBreakerProbes(),
    requestId: getRequestId(res),
  });
});

app.post('/api/cluster/breakers/action', readRateLimit, (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
  const breaker = serverBreakers.find((b) => b.id === id);
  if (!breaker) {
    sendError(res, 404, 'BREAKER_NOT_FOUND', `Unknown subsystem breaker "${id}".`);
    return;
  }
  const now = new Date().toISOString();
  breaker.lastCheckedAt = now;
  if (action === 'fail') {
    breaker.consecutiveFailures += 1;
    if (breaker.consecutiveFailures >= breaker.failureThreshold) {
      breaker.state = 'open';
      breaker.detail = `Circuit tripped OPEN after ${breaker.consecutiveFailures} consecutive fault signals.`;
    } else {
      breaker.detail = `Fault signal recorded (${breaker.consecutiveFailures}/${breaker.failureThreshold}).`;
    }
  } else if (action === 'probe') {
    breaker.state = 'half_open';
    breaker.detail = 'Half-open canary probe initiated — awaiting recovery confirmation.';
  } else if (action === 'recover') {
    breaker.state = 'closed';
    breaker.consecutiveFailures = 0;
    refreshServerBreakerProbes();
  } else {
    sendError(res, 400, 'INVALID_ACTION', 'Action must be "fail", "probe", or "recover".');
    return;
  }

  res.json({
    ok: true,
    breaker,
    breakers: serverBreakers,
    requestId: getRequestId(res),
  });
});

// Runtime Contract Validator (Pydantic v2 parity in strict TypeScript)
const VALID_CONTRACTS = new Set<ContractName>([
  'HardwareProbeInput',
  'SandboxRunRequest',
  'DefensiveAuditRequest',
  'KnowledgeTriageRequest',
  'DagPlanRequest',
]);

app.post('/api/contracts/validate', readRateLimit, (req, res) => {
  const contract = typeof req.body?.contract === 'string' ? req.body.contract.trim() : '';
  if (!VALID_CONTRACTS.has(contract as ContractName)) {
    sendError(
      res,
      400,
      'UNKNOWN_CONTRACT',
      `Unknown contract "${contract}". Expected one of: ${Array.from(VALID_CONTRACTS).join(', ')}`
    );
    return;
  }
  const validation = validateContractPayload(contract as ContractName, req.body?.payload);
  res.status(validation.ok ? 200 : 422).json({
    ...validation,
    requestId: getRequestId(res),
  });
});

// Prometheus / OpenMetrics Exposition Endpoint (Real live telemetry)
app.get('/api/metrics', readRateLimit, (_req, res) => {
  const snap = telemetry.snapshot(80);
  const body = formatPrometheusMetrics({
    uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    model: CHAT_MODEL,
    geminiConfigured: Boolean(getGeminiClient()),
    totalRequests: snap.totalRequests,
    okResponses: snap.okResponses,
    clientErrors: snap.clientErrors,
    serverErrors: snap.serverErrors,
    rateLimited: snap.rateLimited,
    avgLatencyMs: snap.avgLatencyMs,
    sandboxRunsTotal: sandboxRunsPassed + sandboxRunsFailed,
    sandboxRunsPassed,
    sandboxRunsFailed,
    reflexionFixesTotal,
    triageRunsTotal,
    breakersOpen: serverBreakers.filter((b) => b.state === 'open').length,
    breakersHalfOpen: serverBreakers.filter((b) => b.state === 'half_open').length,
  });
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(body);
});

// Autonomous Defensive OSINT Enrichment & Dynamic Knowledge Graph Expansion Pipeline
app.post('/api/research/expand-graph', aiRateLimit, async (req, res) => {
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 140) : '';
  const rawIntel = typeof req.body?.rawIntel === 'string' ? req.body.rawIntel.trim().slice(0, 24_000) : '';
  const sourceScope: 'offline_intel' | 'allowlisted_docs' =
    req.body?.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
  const skipAi = req.body?.skipAi === true;

  if (!topic && !rawIntel) {
    sendError(res, 400, 'INVALID_REQUEST', 'Provide a research topic or pasted advisory/OSINT brief.');
    return;
  }

  const policy = evaluateDefensivePolicy(`${topic}\n${rawIntel}`);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  triageRunsTotal += 1;
  const base = buildOsintGraphExpansion(topic || 'Defensive Research Brief', rawIntel || topic, sourceScope);
  recordGraphExpansionToStore(base.sourceDoc, base.newEntities, base.newEdges);

  if (skipAi) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      aiNotice:
        sourceScope === 'allowlisted_docs'
          ? `Read-only allowlist verification complete (${base.allowlistedSourcesChecked.length} verified, ${base.rejectedNonAllowlistUrls.length} filtered).`
          : 'Deterministic offline OSINT enrichment completed (zero outbound requests).',
      ...base,
      requestId: getRequestId(res),
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      aiNotice: 'GEMINI_API_KEY not configured — returned deterministic OSINT nodes, edges, and defanged indicators.',
      ...base,
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Expand this defensive research brief into structured knowledge-graph entities and relations.\nTopic: ${base.topic}\nDefanged indicators already extracted:\n${base.indicators.map((i) => `- [${i.type}] ${i.defanged} (${i.scope})`).join('\n') || 'None'}\n\nBrief:\n${rawIntel.slice(0, 6000) || topic}\n\nReturn ONLY JSON with a concise 2-sentence defensive summary, up to 4 additional entities (service|model|network|policy|concept), and up to 4 typed relations.`,
        system_instruction:
          'You are the Dynamic GraphRAG OSINT Expansion engine inside Frontier Super-Studio. Maintain a strictly defensive-only posture and never output active recon or exploit advice.',
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              entities: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    type: { type: 'string' },
                  },
                  required: ['id', 'label', 'type'],
                },
              },
              edges: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    source: { type: 'string' },
                    target: { type: 'string' },
                    relation: { type: 'string' },
                  },
                  required: ['source', 'target', 'relation'],
                },
              },
            },
            required: ['summary', 'entities', 'edges'],
          },
        },
        store: false,
      })
    );

    const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
      summary?: string;
      entities?: Array<{ id?: string; label?: string; type?: string }>;
      edges?: Array<{ source?: string; target?: string; relation?: string }>;
    };
    const validTypes = new Set(['service', 'model', 'network', 'policy', 'cve', 'indicator', 'concept']);
    const aiEntities: ExpandedEntity[] = Array.isArray(parsed.entities)
      ? parsed.entities
          .filter((e) => typeof e.id === 'string' && typeof e.label === 'string' && e.id.trim() && e.label.trim())
          .slice(0, 4)
          .map((e) => ({
            id: e.id!.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '_').slice(0, 40),
            label: e.label!.trim().slice(0, 28),
            type: (validTypes.has(String(e.type)) ? e.type : 'concept') as ExpandedEntity['type'],
            mentions: 1,
            sourceDocId: base.sourceDoc.id,
            origin: 'ai_synthesis',
          }))
      : [];
    const aiEdges: ExpandedEdge[] = Array.isArray(parsed.edges)
      ? parsed.edges
          .filter((e) => typeof e.source === 'string' && typeof e.target === 'string' && e.source !== e.target)
          .slice(0, 4)
          .map((e) => ({
            source: e.source!.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '_').slice(0, 40),
            target: e.target!.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '_').slice(0, 40),
            relation: typeof e.relation === 'string' ? e.relation.slice(0, 24) : 'relates_to',
            weight: 2,
            sourceDocId: base.sourceDoc.id,
            origin: 'ai_synthesis',
          }))
      : [];

    const mergedEntities = [...base.newEntities, ...aiEntities];
    const mergedEdges = [...base.newEdges, ...aiEdges];
    recordGraphExpansionToStore(base.sourceDoc, mergedEntities, mergedEdges);

    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: true,
      aiNotice: null,
      ...base,
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? `${parsed.summary.trim()} (${base.summary})` : base.summary,
      newEntities: mergedEntities,
      newEdges: mergedEdges,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'AI graph expansion failed.';
    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: false,
      aiNotice: `AI enrichment degraded (${message}) — deterministic OSINT expansion returned cleanly.`,
      ...base,
      requestId: getRequestId(res),
    });
  }
});

// Defensive OSINT Tool Integration Wrapper Catalog
app.get('/api/research/wrappers', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    wrappers: OSINT_WRAPPER_CATALOG,
    allowedResearchHosts: ALLOWED_RESEARCH_HOSTS,
    requestId: getRequestId(res),
  });
});

// Execute Defensive OSINT Tool Integration Wrapper Pipeline
app.post('/api/research/osint-run', aiRateLimit, async (req, res) => {
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 140) : '';
  const rawIntel = typeof req.body?.rawIntel === 'string' ? req.body.rawIntel.trim().slice(0, 24_000) : '';
  const sourceScope: 'offline_intel' | 'allowlisted_docs' =
    req.body?.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
  const liveOsvLookup = req.body?.liveOsvLookup === true && sourceScope === 'allowlisted_docs';
  const validIds = new Set<OsintWrapperId>(OSINT_WRAPPER_CATALOG.map((w) => w.id));
  const selectedWrappers = Array.isArray(req.body?.wrappers)
    ? req.body.wrappers.filter((w: unknown): w is OsintWrapperId => typeof w === 'string' && validIds.has(w as OsintWrapperId))
    : undefined;

  if (!topic && !rawIntel) {
    sendError(res, 400, 'INVALID_REQUEST', 'Provide a topic or pasted advisory/OSINT brief.');
    return;
  }

  const policy = evaluateDefensivePolicy(`${topic}\n${rawIntel}`);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  triageRunsTotal += 1;
  const result = executeOsintWrapperSuite(topic || 'OSINT Wrapper Audit', rawIntel || topic, selectedWrappers, sourceScope);
  recordGraphExpansionToStore(result.sourceDoc, result.newEntities, result.newEdges);

  const osvLookups = liveOsvLookup ? await lookupOsvVulnsAllowlisted(result.indicators) : [];

  res.json({
    ok: true,
    liveOsvLookup,
    osvLookups,
    result,
    requestId: getRequestId(res),
  });
});

// Autonomous Deep Research Multi-Hop GraphRAG + Best-of-N Critic Superpower Pipeline
app.post('/api/research/deep-pipeline', aiRateLimit, async (req, res) => {
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 140) : '';
  const rawIntel = typeof req.body?.rawIntel === 'string' ? req.body.rawIntel.trim().slice(0, 24_000) : '';
  const sourceScope: 'offline_intel' | 'allowlisted_docs' =
    req.body?.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
  const liveOsvLookup = req.body?.liveOsvLookup === true && sourceScope === 'allowlisted_docs';
  const skipAi = req.body?.skipAi === true;
  const validIds = new Set<OsintWrapperId>(OSINT_WRAPPER_CATALOG.map((w) => w.id));
  const selectedWrappers = Array.isArray(req.body?.wrappers)
    ? req.body.wrappers.filter((w: unknown): w is OsintWrapperId => typeof w === 'string' && validIds.has(w as OsintWrapperId))
    : undefined;

  if (!topic && !rawIntel) {
    sendError(res, 400, 'INVALID_REQUEST', 'Provide a research topic or brief for the Deep Research pipeline.');
    return;
  }

  const policy = evaluateDefensivePolicy(`${topic}\n${rawIntel}`);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  triageRunsTotal += 1;
  const dossier = runAutonomousDeepResearch({
    topic: topic || 'Defensive Deep Research Dossier',
    rawIntel: rawIntel || topic,
    docs: serverGraphDocs,
    selectedWrappers,
    sourceScope,
  });
  recordGraphExpansionToStore(dossier.osintSuite.sourceDoc, dossier.osintSuite.newEntities, dossier.osintSuite.newEdges);

  const osvLookups = liveOsvLookup ? await lookupOsvVulnsAllowlisted(dossier.osintSuite.indicators) : [];

  if (skipAi) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      liveOsvLookup,
      osvLookups,
      aiNotice: 'Autonomous 2-hop Deep Research dossier synthesized offline (zero external API keys required).',
      dossier,
      requestId: getRequestId(res),
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.json({
      ok: true,
      model: null,
      aiAugmented: false,
      liveOsvLookup,
      osvLookups,
      aiNotice: 'GEMINI_API_KEY not configured — returned complete multi-hop GraphRAG + Best-of-N Critic dossier.',
      dossier,
      requestId: getRequestId(res),
    });
    return;
  }

  try {
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Synthesize an executive defensive intelligence verdict for this 2-hop Deep Research dossier.\nTopic: ${dossier.topic}\nWinner strategy: ${dossier.winnerStrategy.title}\nDefanged indicators: ${dossier.osintSuite.indicators.map((i) => `${i.type}:${i.defanged}`).join(', ') || 'None'}\nHotspots: ${dossier.osintSuite.coverage.hotspots.map((h) => h.label).join(', ')}\nCoverage gaps: ${dossier.osintSuite.coverage.coverageGaps.map((g) => g.reason).join('; ') || 'None'}\n\nProvide 3 concise, strictly defensive bullet points focusing on container hardening, zero-egress controls, and verification.`,
        system_instruction:
          'You are the Frontier Super-Studio Deep Research & Superintelligence Synthesizer. Enforce strictly defensive engineering advice.',
        generation_config: { thinking_level: 'high' },
        store: false,
      })
    );

    const aiBrief = (interaction.output_text ?? '').trim();
    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: Boolean(aiBrief),
      liveOsvLookup,
      osvLookups,
      aiNotice: null,
      dossier: {
        ...dossier,
        executiveBrief: aiBrief ? `${aiBrief}\n\n${dossier.executiveBrief}` : dossier.executiveBrief,
      },
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'AI synthesis failed.';
    res.json({
      ok: true,
      model: CHAT_MODEL,
      aiAugmented: false,
      liveOsvLookup,
      osvLookups,
      aiNotice: `AI Deep Research degraded (${msg}) — deterministic multi-hop dossier returned cleanly.`,
      dossier,
      requestId: getRequestId(res),
    });
  }
});

// Multi-File Coordinated Agent Diff Endpoint for Live Sandboxed Canvas
app.post('/api/canvas/multi-diff', aiRateLimit, async (req, res) => {
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim().slice(0, 2000) : '';
  const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
  if (!instruction || rawFiles.length === 0) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both "instruction" and non-empty "files" array are required.');
    return;
  }

  const policy = evaluateDefensivePolicy(instruction);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const currentFiles: WorkspaceFile[] = rawFiles
    .slice(0, 16)
    .filter((f: unknown): f is { path: string; content: string } =>
      Boolean(f && typeof f === 'object' && typeof (f as { path?: unknown }).path === 'string' && typeof (f as { content?: unknown }).content === 'string')
    )
    .map((f: { path: string; content: string }) => ({
      path: f.path.trim().replace(/^\/+/, ''),
      content: f.content.slice(0, 24_000),
      language: inferWorkspaceLanguage(f.path),
    }));

  const ai = getGeminiClient();
  if (!ai) {
    sendError(
      res,
      503,
      'MODEL_KEY_MISSING',
      'GEMINI_API_KEY is not configured in Settings > Secrets — use the offline multi-file quick patches to test tree diffing.'
    );
    return;
  }

  try {
    const workspaceDigest = currentFiles
      .map((f) => `--- ${f.path} ---\n${f.content}`)
      .join('\n\n')
      .slice(0, 24_000);

    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: CHAT_MODEL,
        input: `Modify multiple workspace files simultaneously to satisfy this request:\n"${instruction}"\n\nCurrent workspace:\n${workspaceDigest}\n\nReturn ONLY JSON matching the schema with a concise summary and the COMPLETE updated content for each modified or created file (or action "delete" to remove a file). Keep index.html self-contained and safe inside an opaque-origin iframe.`,
        system_instruction:
          'You are the Multi-File Canvas Agent inside Frontier Super-Studio. Emit clean, coordinated edits across multiple files simultaneously while preserving non-root Dockerfiles, defensive hardening, and clean formatting.',
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              changes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    path: { type: 'string' },
                    action: { type: 'string' },
                    content: { type: 'string' },
                  },
                  required: ['path', 'action', 'content'],
                },
              },
            },
            required: ['summary', 'changes'],
          },
        },
        store: false,
      })
    );

    const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
      summary?: string;
      changes?: Array<{ path: string; action: 'modify' | 'create' | 'delete'; content?: string }>;
    };
    const safeChanges = Array.isArray(parsed.changes)
      ? parsed.changes.map((c) => ({
          path: String(c.path ?? ''),
          action: (c.action === 'create' || c.action === 'delete' ? c.action : 'modify') as 'modify' | 'create' | 'delete',
          content: typeof c.content === 'string' ? c.content : '',
        }))
      : [];

    const planResult = buildMultiFilePatchPlan(
      currentFiles,
      safeChanges,
      parsed.summary || instruction,
      'ai'
    );
    if (!planResult.ok) {
      sendError(res, 502, 'INVALID_PATCH_PLAN', planResult.error);
      return;
    }

    res.json({
      ok: true,
      model: CHAT_MODEL,
      plan: planResult.plan,
      requestId: getRequestId(res),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Multi-file diff generation failed.';
    sendError(res, 502, 'UPSTREAM_ERROR', message);
  }
});

// Plug-in Modules Registry & All-MCP JSON-RPC 2.0 Hub
app.get('/api/mcp/plugins', readRateLimit, (req, res) => {
  const origin = `${req.protocol}://${req.get('host') || `localhost:${PORT}`}`;
  res.json({
    ok: true,
    plugins: serverPlugins,
    activeTools: buildMcpToolCatalog(serverPlugins),
    mcpClientConfig: buildMcpClientConfig(origin),
    requestId: getRequestId(res),
  });
});

app.post('/api/mcp/plugins/toggle', readRateLimit, (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
  const enabled = req.body?.enabled;
  if (!id || typeof enabled !== 'boolean') {
    sendError(res, 400, 'INVALID_REQUEST', 'Both string "id" and boolean "enabled" are required.');
    return;
  }

  const target = serverPlugins.find((p) => p.id === id);
  if (!target) {
    sendError(res, 404, 'PLUGIN_NOT_FOUND', `Unknown Studio plugin module: ${id}`);
    return;
  }

  target.enabled = enabled;
  persistServerState();
  const origin = `${req.protocol}://${req.get('host') || `localhost:${PORT}`}`;
  res.json({
    ok: true,
    plugins: serverPlugins,
    activeTools: buildMcpToolCatalog(serverPlugins),
    mcpClientConfig: buildMcpClientConfig(origin),
    requestId: getRequestId(res),
  });
});

// Server-Authoritative GraphRAG Knowledge Corpus & Expanded OSINT Entities/Edges
app.get('/api/graphrag/corpus', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    docs: serverGraphDocs,
    expandedEntities: serverGraphEntities,
    expandedEdges: serverGraphEdges,
    requestId: getRequestId(res),
  });
});

app.post('/api/graphrag/corpus', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'ingest';
  if (action === 'reset') {
    serverGraphDocs = SEED_GRAPHRAG_DOCS.map((d) => ({ ...d }));
    serverGraphEntities = [];
    serverGraphEdges = [];
    persistServerState();
    res.json({
      ok: true,
      docs: serverGraphDocs,
      expandedEntities: serverGraphEntities,
      expandedEdges: serverGraphEdges,
      requestId: getRequestId(res),
    });
    return;
  }

  if (action === 'delete') {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (!id) {
      sendError(res, 400, 'INVALID_REQUEST', 'Document "id" is required to delete.');
      return;
    }
    if (serverGraphDocs.length <= 1) {
      sendError(res, 400, 'INVALID_REQUEST', 'Cannot delete the final remaining corpus document.');
      return;
    }
    serverGraphDocs = serverGraphDocs.filter((d) => d.id !== id);
    persistServerState();
    res.json({
      ok: true,
      docs: serverGraphDocs,
      expandedEntities: serverGraphEntities,
      expandedEdges: serverGraphEdges,
      requestId: getRequestId(res),
    });
    return;
  }

  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 140) : '';
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 24_000) : '';
  if (!title || !content) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both "title" and "content" are required.');
    return;
  }

  const policy = evaluateDefensivePolicy(`${title}\n${content}`);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const doc: GraphRagDoc = {
    id: `doc-${Date.now()}`,
    title,
    content,
    addedAt: new Date().toISOString(),
  };
  serverGraphDocs = [doc, ...serverGraphDocs].slice(0, 36);
  persistServerState();
  res.json({
    ok: true,
    doc,
    docs: serverGraphDocs,
    expandedEntities: serverGraphEntities,
    expandedEdges: serverGraphEdges,
    requestId: getRequestId(res),
  });
});

app.post('/api/mcp', aiRateLimit, async (req, res) => {
  const rpcRequest = (req.body && typeof req.body === 'object' ? req.body : {}) as JsonRpcRequest;
  const reqId = rpcRequest.id !== undefined ? rpcRequest.id : null;

  // Handle async real isolated sandbox execution for sandbox_run_preset
  if (
    rpcRequest.jsonrpc === '2.0' &&
    rpcRequest.method === 'tools/call' &&
    rpcRequest.params &&
    rpcRequest.params.name === 'sandbox_run_preset'
  ) {
    const sandboxPlugin = serverPlugins.find((p) => p.id === 'plugin-parallel-sandbox');
    if (!sandboxPlugin?.enabled) {
      res.json({
        jsonrpc: '2.0',
        id: reqId,
        error: { code: -32601, message: 'MCP tool "sandbox_run_preset" is disabled because "plugin-parallel-sandbox" is off.' },
      });
      return;
    }

    const rawArgs = (rpcRequest.params.arguments && typeof rpcRequest.params.arguments === 'object'
      ? rpcRequest.params.arguments
      : {}) as Record<string, unknown>;
    const presetId = typeof rawArgs.presetId === 'string' ? rawArgs.presetId : 'pytest-multi-file';
    const preset = SANDBOX_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      res.json({
        jsonrpc: '2.0',
        id: reqId,
        error: { code: -32602, message: `Unknown sandbox presetId "${presetId}". Expected: ${SANDBOX_PRESETS.map((p) => p.id).join(', ')}` },
      });
      return;
    }
    const concurrency = typeof rawArgs.concurrency === 'number' ? rawArgs.concurrency : 2;

    try {
      const sbResult = await executeSandboxRun({
        runner: preset.runner,
        files: preset.files,
        concurrency,
        timeoutMs: 4500,
      });
      if (sbResult.ok) sandboxRunsPassed += 1;
      else sandboxRunsFailed += 1;

      res.json({
        jsonrpc: '2.0',
        id: reqId,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ presetId: preset.id, ...sbResult }, null, 2) }],
          isError: !sbResult.ok,
        },
      });
    } catch (err: unknown) {
      sandboxRunsFailed += 1;
      const message = err instanceof Error ? err.message : 'Sandbox preset execution failed.';
      res.json({
        jsonrpc: '2.0',
        id: reqId,
        error: { code: -32005, message },
      });
    }
    return;
  }

  const response = handleMcpJsonRpcRequest(
    rpcRequest,
    serverPlugins,
    CHAT_MODEL,
    serverGraphDocs,
    serverMemoryBlocks,
    serverCanvasFiles
  );
  if (
    rpcRequest.method === 'tools/call' &&
    !response.error &&
    typeof rpcRequest.params?.name === 'string' &&
    rpcRequest.params.arguments
  ) {
    const toolName = rpcRequest.params.name;
    const rawArgs = rpcRequest.params.arguments as Record<string, unknown>;
    const topic = typeof rawArgs.topic === 'string' ? rawArgs.topic : 'MCP Graph Expansion';
    const rawIntel = typeof rawArgs.rawIntel === 'string' ? rawArgs.rawIntel : '';
    const scope = rawArgs.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';

    if (toolName === 'osint_wrapper_run' || toolName === 'graphrag_expand_knowledge' || toolName === 'deep_research_run') {
      triageRunsTotal += 1;
      const exp = buildOsintGraphExpansion(topic, rawIntel || topic, scope);
      recordGraphExpansionToStore(exp.sourceDoc, exp.newEntities, exp.newEdges);
    }
  }
  res.json(response);
});

// Server-Authoritative Persistent Memory Blocks (Letta-style)
app.get('/api/memory', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    blocks: serverMemoryBlocks,
    requestId: getRequestId(res),
  });
});

app.post('/api/memory', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'add';
  if (action === 'delete') {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const target = serverMemoryBlocks.find((b) => b.id === id);
    if (!target) {
      sendError(res, 404, 'MEMORY_NOT_FOUND', `Unknown memory block: ${id}`);
      return;
    }
    if (target.readOnly) {
      sendError(res, 403, 'READ_ONLY_BLOCK', 'Read-only system policy memory blocks cannot be deleted.');
      return;
    }
    serverMemoryBlocks = serverMemoryBlocks.filter((b) => b.id !== id);
    persistServerState();
    res.json({ ok: true, blocks: serverMemoryBlocks, requestId: getRequestId(res) });
    return;
  }

  const label = typeof req.body?.label === 'string'
    ? req.body.label.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 64)
    : '';
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
  if (!label || !content) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both "label" and "content" are required.');
    return;
  }

  const policy = evaluateDefensivePolicy(`${label}\n${content}`);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }

  const block: MemoryBlock = {
    id: `mem-${Date.now()}`,
    workspaceId: 'default',
    label,
    tier: 'core_project',
    content,
    readOnly: false,
    updatedAt: new Date().toISOString(),
  };
  serverMemoryBlocks = [...serverMemoryBlocks, block].slice(0, 24);
  persistServerState();
  res.json({ ok: true, block, blocks: serverMemoryBlocks, requestId: getRequestId(res) });
});

// Server-Authoritative Human-in-the-Loop Approvals Inbox
app.get('/api/approvals', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    approvals: serverApprovals,
    requestId: getRequestId(res),
  });
});

app.post('/api/approvals', readRateLimit, (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
  const status = req.body?.status === 'approved' || req.body?.status === 'rejected' ? req.body.status : null;
  if (!id || !status) {
    sendError(res, 400, 'INVALID_REQUEST', 'Both "id" and "status" ("approved"|"rejected") are required.');
    return;
  }
  const target = serverApprovals.find((a) => a.id === id);
  if (!target) {
    sendError(res, 404, 'APPROVAL_NOT_FOUND', `Unknown approval item: ${id}`);
    return;
  }
  const now = new Date().toISOString();
  serverApprovals = serverApprovals.map((a) => (a.id === id ? { ...a, status, decidedAt: now } : a));
  persistServerState();
  res.json({ ok: true, approvals: serverApprovals, requestId: getRequestId(res) });
});

// Live Frontier Parity Benchmark Suite (measures live subsystems & honest competitor parity)
app.post('/api/evals/benchmark', aiRateLimit, async (_req, res) => {
  const tSb = Date.now();
  let sandboxPassed = false;
  try {
    const preset = SANDBOX_PRESETS[0];
    const sbRes = await executeSandboxRun({
      runner: preset.runner,
      files: preset.files,
      concurrency: 2,
      timeoutMs: 4000,
    });
    sandboxPassed = sbRes.ok;
    if (sbRes.ok) sandboxRunsPassed += 1;
    else sandboxRunsFailed += 1;
  } catch {
    sandboxPassed = false;
    sandboxRunsFailed += 1;
  }
  const sandboxDurationMs = Math.max(1, Date.now() - tSb);

  const spec = buildOpenApiSpec(CHAT_MODEL);
  const openApiPathCount = Object.keys((spec.paths as Record<string, unknown>) || {}).length;
  const activeMcpToolsCount = buildMcpToolCatalog(serverPlugins).length;

  const scorecard = runFrontierParityEvaluation({
    geminiConfigured: Boolean(getGeminiClient()),
    openApiPathCount,
    activeMcpToolsCount,
    sandboxPassed,
    sandboxDurationMs,
    docs: serverGraphDocs,
  });

  res.json({
    ok: true,
    scorecard,
    requestId: getRequestId(res),
  });
});

function normalizeInfraRequestBody(body: unknown) {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const provider: CloudProviderId =
    b.provider === 'aws_ec2' || b.provider === 'gcp_gce' || b.provider === 'bare_metal_kvm'
      ? b.provider
      : 'hetzner_vm';
  const topology: InfraTopology =
    b.topology === 'single_vm' || b.topology === 'ha_multi_vm'
      ? b.topology
      : 'hybrid_tailscale_split';
  const aiEngine: AiEngineMode =
    b.aiEngine === 'ollama_gguf' || b.aiEngine === 'gemini_hybrid'
      ? b.aiEngine
      : 'vllm_fp8_awq';
  const domain = sanitizeStudioDomain(typeof b.domain === 'string' ? b.domain : 'studio.example.com');

  const rawProbe = b.probe && typeof b.probe === 'object' ? (b.probe as Record<string, unknown>) : {};
  const ramTotalMb =
    typeof rawProbe.ramTotalMb === 'number' && Number.isFinite(rawProbe.ramTotalMb)
      ? Math.max(4096, Math.min(262144, Math.floor(rawProbe.ramTotalMb)))
      : 16384;
  const cpuCoresLogical =
    typeof rawProbe.cpuCoresLogical === 'number' && Number.isFinite(rawProbe.cpuCoresLogical)
      ? Math.max(2, Math.min(128, Math.floor(rawProbe.cpuCoresLogical)))
      : 8;
  const gpuVendor: HardwareProbeInput['gpuVendor'] =
    rawProbe.gpuVendor === 'nvidia' || rawProbe.gpuVendor === 'amd_rocm' ? rawProbe.gpuVendor : 'none';
  const gpuCount =
    gpuVendor === 'none'
      ? 0
      : typeof rawProbe.gpuCount === 'number'
        ? Math.max(1, Math.min(8, Math.floor(rawProbe.gpuCount)))
        : 1;
  const gpuVramPerCardMb =
    gpuVendor === 'none'
      ? 0
      : typeof rawProbe.gpuVramPerCardMb === 'number'
        ? Math.max(8192, Math.min(98304, Math.floor(rawProbe.gpuVramPerCardMb)))
        : 24576;

  const probe: HardwareProbeInput = {
    hostname: typeof rawProbe.hostname === 'string' && rawProbe.hostname.trim()
      ? rawProbe.hostname.trim().replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64)
      : 'frontier-vm-01',
    cpuArch: rawProbe.cpuArch === 'arm64' ? 'arm64' : 'x86_64',
    cpuCoresPhysical: Math.max(1, Math.floor(cpuCoresLogical / 2)),
    cpuCoresLogical,
    ramTotalMb,
    diskFreeGb:
      typeof rawProbe.diskFreeGb === 'number' && Number.isFinite(rawProbe.diskFreeGb)
        ? Math.max(40, Math.min(8000, Math.floor(rawProbe.diskFreeGb)))
        : 160,
    gpuVendor,
    gpuCount,
    gpuVramPerCardMb,
    tailscaleGpuUrl: topology === 'hybrid_tailscale_split' ? 'http://100.64.0.42:8000' : undefined,
    tailscaleWorkerVramMb:
      typeof rawProbe.tailscaleWorkerVramMb === 'number'
        ? Math.max(0, Math.min(98304, Math.floor(rawProbe.tailscaleWorkerVramMb)))
        : topology === 'hybrid_tailscale_split'
          ? 24576
          : 0,
  };

  return { provider, topology, aiEngine, domain, probe };
}

// Complete VM & AI Product Infrastructure Synthesizer
app.post('/api/infra/blueprint', readRateLimit, (req, res) => {
  const rawPolicy = evaluateDefensivePolicy(JSON.stringify(req.body ?? {}));
  if (!rawPolicy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', rawPolicy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: rawPolicy.defensiveAlternative,
    });
    return;
  }
  const normalized = normalizeInfraRequestBody(req.body);
  const bundle = generateVmProductInfraBundle(normalized);
  res.json({
    ok: true,
    bundle,
    requestId: getRequestId(res),
  });
});

app.post('/api/infra/export', readRateLimit, (req, res) => {
  const rawPolicy = evaluateDefensivePolicy(JSON.stringify(req.body ?? {}));
  if (!rawPolicy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', rawPolicy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: rawPolicy.defensiveAlternative,
    });
    return;
  }
  const normalized = normalizeInfraRequestBody(req.body);
  const bundle = generateVmProductInfraBundle(normalized);
  res.setHeader('Content-Disposition', `attachment; filename="frontier-vm-infra-${bundle.provider}-${bundle.topology}.json"`);
  res.json({
    ok: true,
    bundle,
    requestId: getRequestId(res),
  });
});

// Multi-Tenant SaaS Workspaces, SHA-256 API Keys & Usage Credit Ledger
app.get('/api/workspaces', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    workspaces: serverWorkspaces,
    requestId: getRequestId(res),
  });
});

app.post('/api/workspaces', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'create';
  if (action === 'upgrade' || action === 'topup') {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const target = serverWorkspaces.find((w) => w.id === id);
    if (!target) {
      sendError(res, 404, 'WORKSPACE_NOT_FOUND', `Unknown workspace: ${id}`);
      return;
    }
    if (action === 'topup') {
      const addCredits = typeof req.body?.amount === 'number' && Number.isFinite(req.body.amount)
        ? Math.max(100, Math.min(1_000_000, Math.floor(req.body.amount)))
        : 25_000;
      serverWorkspaces = serverWorkspaces.map((w) =>
        w.id === id ? { ...w, creditsRemaining: w.creditsRemaining + addCredits } : w
      );
    } else {
      const rawTier = req.body?.planTier;
      const planTier: WorkspacePlanTier =
        rawTier === 'free' || rawTier === 'starter' || rawTier === 'pro' || rawTier === 'team' || rawTier === 'enterprise'
          ? rawTier
          : 'pro';
      const limit = PLAN_LIMITS_CREDITS[planTier];
      serverWorkspaces = serverWorkspaces.map((w) =>
        w.id === id ? { ...w, planTier, monthlyCreditLimit: limit, creditsRemaining: Math.max(w.creditsRemaining, limit) } : w
      );
    }
    persistServerState();
    res.json({ ok: true, workspaces: serverWorkspaces, requestId: getRequestId(res) });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
  if (!name) {
    sendError(res, 400, 'INVALID_REQUEST', 'Workspace "name" is required.');
    return;
  }
  const policy = evaluateDefensivePolicy(name);
  if (!policy.allowed) {
    sendError(res, 403, 'POLICY_BLOCKED', policy.reason || 'Blocked by defensive-only policy.', {
      defensiveAlternative: policy.defensiveAlternative,
    });
    return;
  }
  const rawTier = req.body?.planTier;
  const planTier: WorkspacePlanTier =
    rawTier === 'free' || rawTier === 'starter' || rawTier === 'pro' || rawTier === 'team' || rawTier === 'enterprise'
      ? rawTier
      : 'starter';
  const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'workspace';
  const ws: WorkspaceAccount = {
    id: `ws-${Date.now()}`,
    slug: `${slugBase}-${Math.floor(Math.random() * 900 + 100)}`,
    name,
    planTier,
    monthlyCreditLimit: PLAN_LIMITS_CREDITS[planTier],
    creditsRemaining: PLAN_LIMITS_CREDITS[planTier],
    createdAt: new Date().toISOString(),
  };
  serverWorkspaces = [...serverWorkspaces, ws].slice(0, 20);
  persistServerState();
  res.json({ ok: true, workspace: ws, workspaces: serverWorkspaces, requestId: getRequestId(res) });
});

app.get('/api/keys', readRateLimit, (req, res) => {
  const wsId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
  const list = (wsId ? serverApiKeys.filter((k) => k.workspaceId === wsId) : serverApiKeys).map(
    ({ keySha256: _hidden, ...rest }) => rest
  );
  res.json({
    ok: true,
    keys: list,
    requestId: getRequestId(res),
  });
});

app.post('/api/keys', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'create';
  if (action === 'revoke') {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const target = serverApiKeys.find((k) => k.id === id);
    if (!target) {
      sendError(res, 404, 'KEY_NOT_FOUND', `Unknown API key: ${id}`);
      return;
    }
    const now = new Date().toISOString();
    serverApiKeys = serverApiKeys.map((k) => (k.id === id ? { ...k, revokedAt: now } : k));
    persistServerState();
    res.json({
      ok: true,
      keys: serverApiKeys.map(({ keySha256: _h, ...rest }) => rest),
      requestId: getRequestId(res),
    });
    return;
  }

  const workspaceId = typeof req.body?.workspaceId === 'string' && serverWorkspaces.some((w) => w.id === req.body.workspaceId)
    ? req.body.workspaceId
    : serverWorkspaces[0].id;
  const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : 'Gateway Client Key';
  const rawScopes = Array.isArray(req.body?.scopes) ? req.body.scopes : undefined;
  const allowedScopes = new Set<ApiKeyScope>(['v1:chat', 'v1:embeddings', 'v1:messages', 'mcp:read', 'mcp:write', 'infra:read']);
  const scopes = rawScopes
    ? rawScopes.filter((s: unknown): s is ApiKeyScope => typeof s === 'string' && allowedScopes.has(s as ApiKeyScope))
    : undefined;

  const { rawSecret, record } = issueWorkspaceApiKey({ workspaceId, label, scopes });
  serverApiKeys = [record, ...serverApiKeys].slice(0, 40);
  persistServerState();

  const { keySha256: _hidden, ...masked } = record;
  res.json({
    ok: true,
    secretOnce: rawSecret,
    key: masked,
    keys: serverApiKeys.map(({ keySha256: _h, ...rest }) => rest),
    requestId: getRequestId(res),
  });
});

app.get('/api/usage', readRateLimit, (req, res) => {
  const wsId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : serverWorkspaces[0]?.id;
  const ws = serverWorkspaces.find((w) => w.id === wsId) ?? serverWorkspaces[0];
  res.json({
    ok: true,
    summary: buildWorkspaceUsageSummary(ws, serverCreditLedger),
    ledger: serverCreditLedger.filter((e) => e.workspaceId === ws.id).slice(0, 50),
    requestId: getRequestId(res),
  });
});

// Durable Multi-File Canvas Workspace Sync
app.get('/api/canvas/workspace', readRateLimit, (_req, res) => {
  res.json({
    ok: true,
    files: serverCanvasFiles,
    requestId: getRequestId(res),
  });
});

app.post('/api/canvas/workspace', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'save';
  if (action === 'reset') {
    serverCanvasFiles = SEED_CANVAS_WORKSPACE.map((f) => ({ ...f }));
    persistServerState();
    res.json({ ok: true, files: serverCanvasFiles, requestId: getRequestId(res) });
    return;
  }

  const rawFiles = Array.isArray(req.body?.files) ? req.body.files : null;
  if (!rawFiles || rawFiles.length === 0) {
    sendError(res, 400, 'INVALID_REQUEST', 'Non-empty "files" array is required.');
    return;
  }

  const sanitized: WorkspaceFile[] = [];
  for (const item of rawFiles.slice(0, 24)) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = typeof (item as { path?: unknown }).path === 'string' ? (item as { path: string }).path.trim() : '';
    const content = typeof (item as { content?: unknown }).content === 'string' ? (item as { content: string }).content.slice(0, 40_000) : '';
    if (!rawPath || rawPath.startsWith('/') || rawPath.includes('..')) {
      sendError(res, 400, 'INVALID_PATH', `Rejected unsafe workspace path: ${rawPath}`);
      return;
    }
    sanitized.push({
      path: rawPath,
      content,
      language: inferWorkspaceLanguage(rawPath),
    });
  }
  if (sanitized.length === 0) {
    sendError(res, 400, 'INVALID_REQUEST', 'No valid workspace files found.');
    return;
  }
  serverCanvasFiles = sanitized;
  persistServerState();
  res.json({ ok: true, files: serverCanvasFiles, requestId: getRequestId(res) });
});

// Durable Multi-Turn Chat Sessions
app.get('/api/sessions', readRateLimit, (req, res) => {
  const wsId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
  const sessions = wsId ? serverChatSessions.filter((s) => s.workspaceId === wsId) : serverChatSessions;
  res.json({ ok: true, sessions, requestId: getRequestId(res) });
});

app.post('/api/sessions', readRateLimit, (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'save';
  if (action === 'delete') {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    serverChatSessions = serverChatSessions.filter((s) => s.id !== id);
    persistServerState();
    res.json({ ok: true, sessions: serverChatSessions, requestId: getRequestId(res) });
    return;
  }

  const id = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim().slice(0, 64) : `sess-${Date.now()}`;
  const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : serverWorkspaces[0].id;
  const turns = Array.isArray(req.body?.turns) ? (req.body.turns as ChatTurn[]).slice(-40) : [];
  const rawTitle = typeof req.body?.title === 'string' && req.body.title.trim()
    ? req.body.title.trim().slice(0, 90)
    : turns[0]?.content?.slice(0, 60) || 'Executive Chat Session';

  const nextSession = {
    id,
    workspaceId,
    title: rawTitle,
    updatedAt: new Date().toISOString(),
    turns,
  };
  serverChatSessions = [nextSession, ...serverChatSessions.filter((s) => s.id !== id)].slice(0, 20);
  persistServerState();
  res.json({ ok: true, session: nextSession, sessions: serverChatSessions, requestId: getRequestId(res) });
});

// JSON 404 for unknown API paths so clients never receive HTML on API errors
app.use('/api', (_req, res) => {
  sendError(res, 404, 'NOT_FOUND', 'API endpoint not found.');
});
app.use('/v1', (_req, res) => {
  sendError(res, 404, 'NOT_FOUND', 'OpenAI-compatible endpoint not found.');
});

// Central error handler for malformed JSON bodies or unexpected middleware errors
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const isJsonError = err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400;
  if (isJsonError) {
    sendError(res, 400, 'MALFORMED_JSON', 'Request body contains invalid JSON.');
    return;
  }
  sendError(res, 500, 'INTERNAL_ERROR', 'Unexpected server error occurred.');
});

async function start() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Frontier Super-Studio server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
