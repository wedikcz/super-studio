/**
 * Pure multi-provider API contract translators enabling OpenAI (/v1/responses, /v1/chat/completions),
 * Anthropic (/v1/messages), and safe server-side Tool-Calling parity on top of Interactions API.
 */
import { runDeterministicSastScan, type ScanLanguage } from './sastScanner.ts';
import { resolveTierFromHardware } from './autoProfiler.ts';
import { SEED_GRAPHRAG_DOCS, queryGraphRag, type LightRagMode } from './graphRag.ts';
import { buildOpenApiSpec } from './apiGateway.ts';
import { buildOsintGraphExpansion } from './graphExpansion.ts';
import { buildMultiFilePatchPlan, SEED_CANVAS_WORKSPACE } from './workspaceTree.ts';
import { evaluateLamActionPolicy, type LamActionSpec } from './superAgentDag.ts';

export interface NormalizedProviderRequest {
  systemInstruction: string;
  prompt: string;
  model: string;
  highThinking: boolean;
  stream: boolean;
}

/**
 * Normalizes an Anthropic Messages API (/v1/messages) payload.
 * Supports string or text-block array content per Anthropic spec.
 */
export function normalizeAnthropicMessagesRequest(
  body: Record<string, unknown> | undefined
): { ok: true; value: NormalizedProviderRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: 'Field "messages" must be a non-empty array.' };
  }

  const systemRaw = body.system;
  let systemInstruction = '';
  if (typeof systemRaw === 'string') {
    systemInstruction = systemRaw.trim().slice(0, 8000);
  } else if (Array.isArray(systemRaw)) {
    systemInstruction = systemRaw
      .map((b) => (b && typeof b === 'object' && typeof (b as Record<string, unknown>).text === 'string'
        ? ((b as Record<string, unknown>).text as string)
        : ''))
      .filter(Boolean)
      .join('\n')
      .slice(0, 8000);
  }

  const parts: string[] = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') {
      return { ok: false, error: 'Each message must be an object with role and content.' };
    }
    const role = (msg as Record<string, unknown>).role;
    const content = (msg as Record<string, unknown>).content;
    if (role !== 'user' && role !== 'assistant') {
      return { ok: false, error: `Unsupported Anthropic message role: ${String(role)}` };
    }
    let text = '';
    if (typeof content === 'string') {
      text = content.trim();
    } else if (Array.isArray(content)) {
      text = content
        .map((blk) =>
          blk && typeof blk === 'object' && (blk as Record<string, unknown>).type === 'text' &&
          typeof (blk as Record<string, unknown>).text === 'string'
            ? ((blk as Record<string, unknown>).text as string)
            : ''
        )
        .filter(Boolean)
        .join('\n')
        .trim();
    }
    if (!text) {
      return { ok: false, error: 'Each message must contain non-empty text content.' };
    }
    parts.push(`${role.toUpperCase()}: ${text.slice(0, 12000)}`);
  }

  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'gemini-helium';
  const highThinking = /opus|sonnet-?4|think|reason|high/i.test(model) || Boolean(body.thinking);
  const stream = body.stream === true;

  return {
    ok: true,
    value: {
      systemInstruction,
      prompt: parts.join('\n\n'),
      model,
      highThinking,
      stream,
    },
  };
}

/**
 * Normalizes an OpenAI Responses API (/v1/responses) payload.
 */
export function normalizeOpenAiResponsesRequest(
  body: Record<string, unknown> | undefined
): { ok: true; value: NormalizedProviderRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const rawInput = body.input;
  let prompt = '';
  if (typeof rawInput === 'string') {
    prompt = rawInput.trim();
  } else if (Array.isArray(rawInput)) {
    prompt = rawInput
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          if (typeof obj.content === 'string') {
            return `${typeof obj.role === 'string' ? obj.role.toUpperCase() + ': ' : ''}${obj.content}`;
          }
          if (typeof obj.text === 'string') return obj.text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n')
      .trim();
  }

  if (!prompt) {
    return { ok: false, error: 'Field "input" must be a non-empty string or array of messages.' };
  }

  const systemInstruction = typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 8000) : '';
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'gemini-helium';
  const reasoningObj = body.reasoning && typeof body.reasoning === 'object'
    ? (body.reasoning as Record<string, unknown>)
    : null;
  const highThinking =
    reasoningObj?.effort === 'high' ||
    /o1|o3|think|reason|high|pro/i.test(model);

  return {
    ok: true,
    value: {
      systemInstruction,
      prompt: prompt.slice(0, 16000),
      model,
      highThinking,
      stream: body.stream === true,
    },
  };
}

export function formatOpenAiCompletionChunk(id: string, model: string, deltaText: string, finishReason: 'stop' | null = null): string {
  const payload = {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta: finishReason === 'stop' ? {} : { content: deltaText },
        finish_reason: finishReason,
      },
    ],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function formatAnthropicMessageEnvelope(id: string, model: string, text: string, promptChars: number) {
  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: Math.ceil(promptChars / 4),
      output_tokens: Math.ceil(text.length / 4),
    },
  };
}

export function formatAnthropicSseEvent(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function formatOpenAiResponsesEnvelope(id: string, model: string, text: string, promptChars: number) {
  const createdAt = Math.floor(Date.now() / 1000);
  const inputTokens = Math.ceil(promptChars / 4);
  const outputTokens = Math.ceil(text.length / 4);
  return {
    id,
    object: 'response',
    created_at: createdAt,
    status: 'completed',
    model,
    output: [
      {
        id: `msg_${id}`,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    output_text: text,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  };
}

/**
 * Safe read-only tool declarations exposed to Frontier Super-Studio's server-side tool loop.
 * Strictly zero shell execution, zero external arbitrary network fetches, zero filesystem writes.
 */
export const STUDIO_TOOL_DECLARATIONS = [
  {
    type: 'function' as const,
    name: 'list_studio_routes',
    description: 'Returns the list of active API routes supported by the Frontier Super-Studio gateway.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'run_sast_scan',
    description: 'Runs deterministic defensive static analysis on a code, Dockerfile, Python, TypeScript, or YAML snippet.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Source code or config snippet to inspect.' },
        filePath: { type: 'string', description: 'Optional logical filename such as infra/Dockerfile.' },
        language: { type: 'string', description: 'One of auto, dockerfile, python, typescript, yaml.' },
      },
      required: ['code'],
    },
  },
  {
    type: 'function' as const,
    name: 'resolve_hardware_tier',
    description: 'Computes the recommended Frontier Super-Studio quantization tier and placement strategy from host RAM and GPU VRAM.',
    parameters: {
      type: 'object',
      properties: {
        ramGb: { type: 'number', description: 'Host RAM in gigabytes.' },
        gpuVramGb: { type: 'number', description: 'Total GPU VRAM in gigabytes (0 if CPU-only).' },
        tailscaleGpuVramGb: { type: 'number', description: 'Optional remote Tailscale GPU worker VRAM in GB.' },
      },
      required: ['ramGb', 'gpuVramGb'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_graphrag_corpus',
    description: 'Queries the built-in Frontier Super-Studio LightRAG + Qdrant seed knowledge corpus and returns top ranked chunks and entities.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural language retrieval query.' },
        mode: { type: 'string', description: 'Retrieval mode: mix, hybrid, local, global, or naive.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'expand_osint_knowledge_graph',
    description: 'Runs zero-egress defensive OSINT extraction (CVEs, hashes, defanged URLs/IPs), links runbooks, and returns new GraphRAG entities and edges.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Advisory or research topic title.' },
        rawIntel: { type: 'string', description: 'Raw advisory text, CVE note, or log snippet.' },
      },
      required: ['topic', 'rawIntel'],
    },
  },
  {
    type: 'function' as const,
    name: 'plan_multi_file_workspace_diff',
    description: 'Validates relative workspace paths and plans coordinated unified diff patches across multiple Canvas files.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Concise summary of the multi-file edit.' },
        changes: {
          type: 'array',
          description: 'List of { path, action, content } edits across the workspace.',
          items: { type: 'object' },
        },
      },
      required: ['summary', 'changes'],
    },
  },
  {
    type: 'function' as const,
    name: 'validate_lam_action_policy',
    description: 'Evaluates a proposed LAM browser/UI action against Frontier Super-Studio T0-T4 Zero-Trust & SSRF policies.',
    parameters: {
      type: 'object',
      properties: {
        actionType: { type: 'string', description: 'navigate, inspect, screenshot, wait, click, fill, or submit.' },
        targetUrl: { type: 'string', description: 'Optional target HTTPS URL.' },
        description: { type: 'string', description: 'Human-readable description of the action.' },
        networkScope: { type: 'string', description: 'offline or allowlist.' },
      },
      required: ['actionType', 'description'],
    },
  },
];

export interface ExecutedToolResult {
  toolName: string;
  ok: boolean;
  summary: string;
  payload: unknown;
  durationMs: number;
}

export function executeStudioTool(name: string, rawArgs: unknown, model: string): ExecutedToolResult {
  const started = Date.now();
  const args = rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};

  try {
    if (name === 'list_studio_routes') {
      const spec = buildOpenApiSpec(model) as { paths?: Record<string, unknown> };
      const routes = Object.keys(spec.paths ?? {});
      return {
        toolName: name,
        ok: true,
        summary: `Enumerated ${routes.length} active gateway routes.`,
        payload: { model, routes },
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'run_sast_scan') {
      const code = typeof args.code === 'string' ? args.code.slice(0, 12000) : '';
      const filePath = typeof args.filePath === 'string' ? args.filePath.slice(0, 100) : 'snippet.txt';
      const rawLang = typeof args.language === 'string' ? args.language : 'auto';
      const lang: ScanLanguage =
        rawLang === 'dockerfile' || rawLang === 'python' || rawLang === 'typescript' || rawLang === 'yaml'
          ? rawLang
          : 'auto';
      const findings = runDeterministicSastScan(code, filePath, lang);
      return {
        toolName: name,
        ok: true,
        summary: `Detected ${findings.length} defensive finding(s) in ${filePath}.`,
        payload: { filePath, count: findings.length, findings },
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'resolve_hardware_tier') {
      const ramGb = Math.max(2, Math.min(1024, Number(args.ramGb) || 16));
      const gpuVramGb = Math.max(0, Math.min(512, Number(args.gpuVramGb) || 0));
      const remoteVramGb = Math.max(0, Math.min(512, Number(args.tailscaleGpuVramGb) || 0));
      const tier = resolveTierFromHardware({
        hostname: 'tool-eval-host',
        cpuArch: 'x86_64',
        cpuCoresPhysical: Math.max(2, Math.round(ramGb / 4)),
        cpuCoresLogical: Math.max(4, Math.round(ramGb / 2)),
        ramTotalMb: Math.round(ramGb * 1024),
        diskFreeGb: 200,
        gpuVendor: gpuVramGb > 0 ? 'nvidia' : 'none',
        gpuCount: gpuVramGb > 0 ? 1 : 0,
        gpuVramPerCardMb: Math.round(gpuVramGb * 1024),
        tailscaleGpuUrl: remoteVramGb > 0 ? 'http://100.64.0.42:8000' : undefined,
        tailscaleWorkerVramMb: remoteVramGb > 0 ? Math.round(remoteVramGb * 1024) : undefined,
      });
      return {
        toolName: name,
        ok: true,
        summary: `Resolved ${tier.tier} (${tier.primaryModel}, ${tier.quantization}).`,
        payload: tier,
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'search_graphrag_corpus') {
      const query = typeof args.query === 'string' ? args.query.slice(0, 500) : '';
      const rawMode = typeof args.mode === 'string' ? args.mode : 'mix';
      const mode: LightRagMode =
        rawMode === 'hybrid' || rawMode === 'local' || rawMode === 'global' || rawMode === 'naive'
          ? rawMode
          : 'mix';
      const res = queryGraphRag(SEED_GRAPHRAG_DOCS, query, mode, 3);
      return {
        toolName: name,
        ok: true,
        summary: `Retrieved ${res.chunks.length} chunk(s) and ${res.entities.length} entity node(s) in ${mode} mode.`,
        payload: {
          mode,
          chunks: res.chunks.map((c) => ({ id: c.id, rerankScore: c.rerankScore, text: c.text })),
          entities: res.entities.map((e) => ({ label: e.label, type: e.type })),
        },
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'expand_osint_knowledge_graph') {
      const topic = typeof args.topic === 'string' ? args.topic : 'Defensive Research Brief';
      const rawIntel = typeof args.rawIntel === 'string' ? args.rawIntel : topic;
      const expansion = buildOsintGraphExpansion(topic, rawIntel, 'offline_intel');
      return {
        toolName: name,
        ok: true,
        summary: expansion.summary,
        payload: {
          indicatorCount: expansion.indicators.length,
          newEntitiesCount: expansion.newEntities.length,
          newEdgesCount: expansion.newEdges.length,
          matchedRunbooks: expansion.matchedRunbooks.map((r) => r.title),
        },
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'plan_multi_file_workspace_diff') {
      const summary = typeof args.summary === 'string' ? args.summary : 'Coordinated multi-file update';
      const rawChanges = Array.isArray(args.changes) ? args.changes : [];
      const changes = rawChanges
        .filter((c): c is { path: string; action: 'modify' | 'create' | 'delete'; content?: string } =>
          Boolean(c && typeof c === 'object' && typeof (c as { path?: unknown }).path === 'string')
        )
        .slice(0, 8);
      const planRes = buildMultiFilePatchPlan(SEED_CANVAS_WORKSPACE, changes, summary, 'ai');
      if (!planRes.ok) {
        return {
          toolName: name,
          ok: false,
          summary: planRes.error,
          payload: { error: planRes.error },
          durationMs: Math.max(1, Date.now() - started),
        };
      }
      return {
        toolName: name,
        ok: true,
        summary: `Staged ${planRes.plan.patches.length} coordinated file diff(s).`,
        payload: {
          summary: planRes.plan.summary,
          files: planRes.plan.patches.map((p) => ({
            path: p.filePath,
            action: p.action,
            addedLines: p.addedLines,
            removedLines: p.removedLines,
          })),
        },
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (name === 'validate_lam_action_policy') {
      const rawType = typeof args.actionType === 'string' ? args.actionType : 'inspect';
      const actionType: LamActionSpec['actionType'] =
        rawType === 'navigate' ||
        rawType === 'inspect' ||
        rawType === 'screenshot' ||
        rawType === 'wait' ||
        rawType === 'click' ||
        rawType === 'fill' ||
        rawType === 'submit'
          ? rawType
          : 'inspect';
      const scope = args.networkScope === 'offline' ? 'offline' : 'allowlist';
      const decision = evaluateLamActionPolicy(
        {
          actionType,
          targetUrl: typeof args.targetUrl === 'string' ? args.targetUrl : undefined,
          description: typeof args.description === 'string' ? args.description : 'LAM policy check',
        },
        scope
      );
      return {
        toolName: name,
        ok: decision.allowed,
        summary: decision.allowed
          ? `Allowed (${decision.tier}${decision.requiresApproval ? ', approval required' : ''}).`
          : `Blocked (${decision.tier}): ${decision.blockedReason}`,
        payload: decision,
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    return {
      toolName: name,
      ok: false,
      summary: `Unknown tool "${name}" rejected by allowlist.`,
      payload: { error: `Tool "${name}" is not in the permitted studio tool registry.` },
      durationMs: Math.max(1, Date.now() - started),
    };
  } catch (err: unknown) {
    return {
      toolName: name,
      ok: false,
      summary: err instanceof Error ? err.message : 'Tool execution error.',
      payload: { error: err instanceof Error ? err.message : 'Tool execution error.' },
      durationMs: Math.max(1, Date.now() - started),
    };
  }
}
