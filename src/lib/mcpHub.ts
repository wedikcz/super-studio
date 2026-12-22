/**
 * Frontier Super-Studio All-MCP (Model Context Protocol JSON-RPC 2.0) Hub & Plug-in Module Registry.
 * Unifies OSINT Wrappers, GraphRAG Expansion, Deep Research 2-Hop Engine, Multi-File Canvas Diffs,
 * Parallel Test Sandbox, and Defensive SAST/LAM Policy tools behind standard MCP JSON-RPC 2.0 contracts.
 */

import { evaluateDefensivePolicy, buildOpenApiSpec } from './apiGateway.ts';
import { ALLOWED_RESEARCH_HOSTS, buildOsintGraphExpansion, SAMPLE_OSINT_BRIEF } from './graphExpansion.ts';
import { SEED_GRAPHRAG_DOCS, queryGraphRag, type GraphRagDoc } from './graphRag.ts';
import { OSINT_WRAPPER_CATALOG, executeOsintWrapperSuite } from './osintWrappers.ts';
import { runAutonomousDeepResearch } from './deepResearchEngine.ts';
import { executeStudioTool, STUDIO_TOOL_DECLARATIONS } from './providerAdapters.ts';
import { SANDBOX_PRESETS } from './sandboxContracts.ts';
import { SEED_CANVAS_WORKSPACE, type WorkspaceFile } from './workspaceTree.ts';
import type { PolicyTier } from './superAgentDag.ts';
import { generateVmProductInfraBundle, type AiEngineMode, type CloudProviderId, type InfraTopology } from './vmInfraGenerator.ts';

export type PluginCategory =
  | 'osint'
  | 'graphrag'
  | 'deep_research'
  | 'canvas'
  | 'sandbox'
  | 'security';

export interface StudioPluginModule {
  id: string;
  name: string;
  version: string;
  category: PluginCategory;
  tier: PolicyTier;
  enabled: boolean;
  description: string;
  mcpTools: string[];
  mcpResources: string[];
}

export interface McpToolSpec {
  name: string;
  pluginId: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceSpec {
  uri: string;
  name: string;
  pluginId: string;
  mimeType: string;
  description: string;
}

export interface McpPromptSpec {
  name: string;
  pluginId: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
}

export const INITIAL_STUDIO_PLUGINS: StudioPluginModule[] = [
  {
    id: 'plugin-osint-wrappers',
    name: 'Defensive OSINT Wrapper Suite',
    version: '1.2.0',
    category: 'osint',
    tier: 'T1',
    enabled: true,
    description: 'Zero-egress IOC/CVE/hash defanging, SBOM checks, runbook binding, and allowlist host filtering.',
    mcpTools: ['osint_wrapper_run', 'expand_osint_knowledge_graph'],
    mcpResources: ['osint://wrappers/catalog'],
  },
  {
    id: 'plugin-graphrag-expander',
    name: 'LightRAG & Dynamic Graph Expander',
    version: '1.3.0',
    category: 'graphrag',
    tier: 'T0',
    enabled: true,
    description: 'Hybrid BM25 + semantic GraphRAG retrieval with dynamic entity/edge merging.',
    mcpTools: ['search_graphrag_corpus', 'graphrag_expand_knowledge'],
    mcpResources: ['graphrag://corpus/seed'],
  },
  {
    id: 'plugin-deep-research',
    name: '2-Hop Deep Research Superpower',
    version: '1.1.0',
    category: 'deep_research',
    tier: 'T0',
    enabled: true,
    description: 'Multi-hop GraphRAG retrieval, coverage gap discovery, and Best-of-N Critic strategy selection.',
    mcpTools: ['deep_research_run'],
    mcpResources: ['research://dossiers/sample'],
  },
  {
    id: 'plugin-canvas-multifile',
    name: 'Multi-File Canvas Tree Diff',
    version: '1.0.0',
    category: 'canvas',
    tier: 'T1',
    enabled: true,
    description: 'Relative workspace path validation and coordinated multi-file unified diff planning.',
    mcpTools: ['plan_multi_file_workspace_diff'],
    mcpResources: ['canvas://workspace/tree'],
  },
  {
    id: 'plugin-parallel-sandbox',
    name: 'Parallel Jest & Pytest Sandbox',
    version: '1.1.0',
    category: 'sandbox',
    tier: 'T1',
    enabled: true,
    description: 'Isolated ephemeral test presets and capability probing for Jest and Pytest runners plus VM IaC generation.',
    mcpTools: ['sandbox_run_preset', 'list_studio_routes', 'resolve_hardware_tier', 'infra_generate_bundle'],
    mcpResources: ['sandbox://presets/all', 'gateway://openapi/spec'],
  },
  {
    id: 'plugin-sast-lam-sentinel',
    name: 'Zero-Trust SAST & LAM Sentinel',
    version: '1.4.0',
    category: 'security',
    tier: 'T0',
    enabled: true,
    description: 'Deterministic SAST checks (incl. DEF-DOCKER-011 non-root user) and T0-T4 LAM SSRF policy evaluator.',
    mcpTools: ['run_sast_scan', 'validate_lam_action_policy'],
    mcpResources: ['policy://allowlist/hosts', 'memory://workspace/blocks'],
  },
];

export const MCP_RESOURCES: McpResourceSpec[] = [
  {
    uri: 'osint://wrappers/catalog',
    name: 'Defensive OSINT Wrappers',
    pluginId: 'plugin-osint-wrappers',
    mimeType: 'application/json',
    description: 'Registered zero-egress and allowlist-only OSINT integration wrappers.',
  },
  {
    uri: 'graphrag://corpus/seed',
    name: 'Seed LightRAG Corpus',
    pluginId: 'plugin-graphrag-expander',
    mimeType: 'application/json',
    description: 'Baseline LightRAG & Qdrant knowledge documents.',
  },
  {
    uri: 'research://dossiers/sample',
    name: 'Sample 2-Hop Deep Research Brief',
    pluginId: 'plugin-deep-research',
    mimeType: 'text/plain',
    description: 'Built-in defensive hybrid gateway advisory brief.',
  },
  {
    uri: 'canvas://workspace/tree',
    name: 'Canvas Multi-File Workspace',
    pluginId: 'plugin-canvas-multifile',
    mimeType: 'application/json',
    description: 'Active multi-file Canvas starter repository tree.',
  },
  {
    uri: 'sandbox://presets/all',
    name: 'Parallel Sandbox Test Presets',
    pluginId: 'plugin-parallel-sandbox',
    mimeType: 'application/json',
    description: 'Multi-file Jest and Pytest preset verification workspaces.',
  },
  {
    uri: 'policy://allowlist/hosts',
    name: 'Allowed Research Documentation Hosts',
    pluginId: 'plugin-sast-lam-sentinel',
    mimeType: 'application/json',
    description: 'Strict HTTPS allowlist enforced across Deep Research and LAM tools.',
  },
  {
    uri: 'memory://workspace/blocks',
    name: 'Persistent Workspace Memory Blocks',
    pluginId: 'plugin-sast-lam-sentinel',
    mimeType: 'application/json',
    description: 'Server-authoritative Letta-style memory blocks injected into chat and agents.',
  },
  {
    uri: 'gateway://openapi/spec',
    name: 'Frontier Super-Studio OpenAPI 3.1 Spec',
    pluginId: 'plugin-parallel-sandbox',
    mimeType: 'application/json',
    description: 'Machine-readable OpenAPI 3.1 specification for all Studio gateway routes.',
  },
];

export const MCP_PROMPTS: McpPromptSpec[] = [
  {
    name: 'defensive_osint_triage',
    pluginId: 'plugin-osint-wrappers',
    description: 'Extract and defang CVEs, hashes, and URLs safely before GraphRAG expansion.',
    arguments: [
      { name: 'topic', description: 'Advisory or triage topic title', required: true },
      { name: 'rawIntel', description: 'Pasted log or bulletin snippet', required: true },
    ],
  },
  {
    name: 'deep_research_2hop',
    pluginId: 'plugin-deep-research',
    description: 'Synthesize 2-hop GraphRAG evidence, hotspots, coverage gaps, and remediation plan.',
    arguments: [
      { name: 'topic', description: 'Architecture or vulnerability question', required: true },
    ],
  },
  {
    name: 'multi_file_hardening',
    pluginId: 'plugin-canvas-multifile',
    description: 'Coordinate non-root Dockerfile, index.html banner, and architecture documentation diffs.',
    arguments: [
      { name: 'instruction', description: 'Workspace hardening instruction', required: true },
    ],
  },
];

export function buildMcpToolCatalog(plugins: StudioPluginModule[]): McpToolSpec[] {
  const enabledMap = new Set(plugins.filter((p) => p.enabled).map((p) => p.id));
  const toolToPlugin = new Map<string, string>();
  for (const p of plugins) {
    for (const t of p.mcpTools) toolToPlugin.set(t, p.id);
  }

  const extraTools: McpToolSpec[] = [
    {
      name: 'osint_wrapper_run',
      pluginId: 'plugin-osint-wrappers',
      description: 'Runs selected defensive OSINT tool wrappers (IOC defang, CVE/runbook match, SBOM hash audit, allowlist filter).',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          rawIntel: { type: 'string' },
          sourceScope: { type: 'string', enum: ['offline_intel', 'allowlisted_docs'] },
        },
        required: ['topic'],
      },
    },
    {
      name: 'graphrag_expand_knowledge',
      pluginId: 'plugin-graphrag-expander',
      description: 'Extracts typed entities, relations, and defanged indicators into a dynamic LightRAG delta.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          rawIntel: { type: 'string' },
          sourceScope: { type: 'string', enum: ['offline_intel', 'allowlisted_docs'] },
        },
        required: ['topic'],
      },
    },
    {
      name: 'deep_research_run',
      pluginId: 'plugin-deep-research',
      description: 'Runs the autonomous 2-hop Deep Research pipeline with OSINT wrappers, hotspots/gaps, and Best-of-N Critic.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          rawIntel: { type: 'string' },
          sourceScope: { type: 'string', enum: ['offline_intel', 'allowlisted_docs'] },
        },
        required: ['topic'],
      },
    },
    {
      name: 'sandbox_run_preset',
      pluginId: 'plugin-parallel-sandbox',
      description: 'Executes a multi-file Jest or Pytest preset suite in the isolated ephemeral test sandbox.',
      inputSchema: {
        type: 'object',
        properties: {
          presetId: { type: 'string', enum: ['jest-multi-file', 'pytest-multi-file'] },
          concurrency: { type: 'integer' },
        },
        required: ['presetId'],
      },
    },
    {
      name: 'infra_generate_bundle',
      pluginId: 'plugin-parallel-sandbox',
      description: 'Synthesizes a complete production VM & AI infrastructure bundle (Terraform, Cloud-init, Docker Compose, Caddy, PostgreSQL+pgvector, Prometheus).',
      inputSchema: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['hetzner_vm', 'aws_ec2', 'gcp_gce', 'bare_metal_kvm'] },
          topology: { type: 'string', enum: ['single_vm', 'hybrid_tailscale_split', 'ha_multi_vm'] },
          aiEngine: { type: 'string', enum: ['vllm_fp8_awq', 'ollama_gguf', 'gemini_hybrid'] },
          domain: { type: 'string' },
        },
      },
    },
  ];

  const baseTools: McpToolSpec[] = STUDIO_TOOL_DECLARATIONS.map((decl) => ({
    name: decl.name,
    pluginId: toolToPlugin.get(decl.name) ?? 'plugin-sast-lam-sentinel',
    description: decl.description,
    inputSchema: decl.parameters as Record<string, unknown>,
  }));

  return [...baseTools, ...extraTools].filter((t) => enabledMap.has(t.pluginId));
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Pure JSON-RPC 2.0 Model Context Protocol (MCP) request router enforcing
 * active plugin gating and Zero-Trust defensive policies.
 */
export function handleMcpJsonRpcRequest(
  req: JsonRpcRequest,
  plugins: StudioPluginModule[] = INITIAL_STUDIO_PLUGINS,
  model = 'gemini-helium',
  dynamicDocs: GraphRagDoc[] = SEED_GRAPHRAG_DOCS,
  dynamicMemory: unknown[] = [],
  dynamicCanvasFiles: WorkspaceFile[] = SEED_CANVAS_WORKSPACE
): JsonRpcResponse {
  const id = req.id !== undefined ? req.id : null;
  if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request: expected jsonrpc="2.0" and string method.' },
    };
  }

  const enabledPluginIds = new Set(plugins.filter((p) => p.enabled).map((p) => p.id));
  const method = req.method.trim();
  const params = req.params && typeof req.params === 'object' ? req.params : {};

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'frontier-super-studio-mcp-hub', version: '1.0.0' },
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: false, listChanged: true },
          prompts: { listChanged: false },
        },
        activePlugins: plugins.filter((p) => p.enabled).map((p) => p.id),
      },
    };
  }

  if (method === 'tools/list') {
    const tools = buildMcpToolCatalog(plugins).map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
    return { jsonrpc: '2.0', id, result: { tools } };
  }

  if (method === 'resources/list') {
    const resources = MCP_RESOURCES.filter((r) => enabledPluginIds.has(r.pluginId)).map(
      ({ uri, name, mimeType, description }) => ({ uri, name, mimeType, description })
    );
    return { jsonrpc: '2.0', id, result: { resources } };
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    const resSpec = MCP_RESOURCES.find((r) => r.uri === uri);
    if (!resSpec) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown MCP resource URI: ${uri}` } };
    }
    if (!enabledPluginIds.has(resSpec.pluginId)) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32004, message: `Plugin "${resSpec.pluginId}" is currently disabled.` },
      };
    }

    let payload: unknown = null;
    if (uri === 'osint://wrappers/catalog') payload = OSINT_WRAPPER_CATALOG;
    else if (uri === 'graphrag://corpus/seed') payload = dynamicDocs;
    else if (uri === 'research://dossiers/sample') payload = SAMPLE_OSINT_BRIEF;
    else if (uri === 'canvas://workspace/tree') payload = dynamicCanvasFiles.map((f) => ({ path: f.path, language: f.language }));
    else if (uri === 'sandbox://presets/all') payload = SANDBOX_PRESETS.map((p) => ({ id: p.id, label: p.label, runner: p.runner }));
    else if (uri === 'policy://allowlist/hosts') payload = ALLOWED_RESEARCH_HOSTS;
    else if (uri === 'memory://workspace/blocks') payload = dynamicMemory;
    else if (uri === 'gateway://openapi/spec') payload = buildOpenApiSpec(model);

    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri: resSpec.uri,
            mimeType: resSpec.mimeType,
            text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
          },
        ],
      },
    };
  }

  if (method === 'prompts/list') {
    const prompts = MCP_PROMPTS.filter((p) => enabledPluginIds.has(p.pluginId)).map(
      ({ name, description, arguments: args }) => ({ name, description, arguments: args })
    );
    return { jsonrpc: '2.0', id, result: { prompts } };
  }

  if (method === 'prompts/get') {
    const name = typeof params.name === 'string' ? params.name : '';
    const promptSpec = MCP_PROMPTS.find((p) => p.name === name);
    if (!promptSpec || !enabledPluginIds.has(promptSpec.pluginId)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Prompt unavailable: ${name}` } };
    }
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        description: promptSpec.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `[MCP Prompt ${promptSpec.name}] ${promptSpec.description}\nArguments: ${JSON.stringify(args)}`,
            },
          },
        ],
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    const catalog = buildMcpToolCatalog(plugins);
    const toolSpec = catalog.find((t) => t.name === toolName);

    if (!toolSpec) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `MCP tool "${toolName}" is unknown or its plugin module is disabled.` },
      };
    }

    const policyText = JSON.stringify(args);
    const policy = evaluateDefensivePolicy(policyText);
    if (!policy.allowed) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32003,
          message: policy.reason || 'Blocked by defensive-only MCP policy.',
          data: { defensiveAlternative: policy.defensiveAlternative },
        },
      };
    }

    if (toolName === 'osint_wrapper_run') {
      const topic = typeof args.topic === 'string' ? args.topic : 'MCP OSINT Check';
      const rawIntel = typeof args.rawIntel === 'string' ? args.rawIntel : SAMPLE_OSINT_BRIEF;
      const scope = args.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
      const suite = executeOsintWrapperSuite(topic, rawIntel, undefined, scope);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(suite, null, 2) }],
          isError: false,
        },
      };
    }

    if (toolName === 'graphrag_expand_knowledge') {
      const topic = typeof args.topic === 'string' ? args.topic : 'MCP GraphRAG Expansion';
      const rawIntel = typeof args.rawIntel === 'string' ? args.rawIntel : SAMPLE_OSINT_BRIEF;
      const scope = args.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
      const exp = buildOsintGraphExpansion(topic, rawIntel, scope);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(exp, null, 2) }],
          isError: false,
        },
      };
    }

    if (toolName === 'deep_research_run') {
      const topic = typeof args.topic === 'string' ? args.topic : 'Hybrid Gateway Hardening';
      const rawIntel = typeof args.rawIntel === 'string' ? args.rawIntel : SAMPLE_OSINT_BRIEF;
      const scope = args.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';
      const dossier = runAutonomousDeepResearch({ topic, rawIntel, docs: dynamicDocs, sourceScope: scope });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(dossier, null, 2) }],
          isError: false,
        },
      };
    }

    if (toolName === 'search_graphrag_corpus') {
      const query = typeof args.query === 'string' ? args.query : '';
      const modeRaw = typeof args.mode === 'string' ? args.mode : 'mix';
      const mode = modeRaw === 'local' || modeRaw === 'global' || modeRaw === 'hybrid' || modeRaw === 'naive' ? modeRaw : 'mix';
      const retrieval = queryGraphRag(dynamicDocs, query, mode, 4);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ query, docsCount: dynamicDocs.length, ...retrieval }, null, 2) }],
          isError: false,
        },
      };
    }

    if (toolName === 'infra_generate_bundle') {
      const provider: CloudProviderId =
        args.provider === 'aws_ec2' || args.provider === 'gcp_gce' || args.provider === 'bare_metal_kvm'
          ? args.provider
          : 'hetzner_vm';
      const topology: InfraTopology =
        args.topology === 'single_vm' || args.topology === 'ha_multi_vm'
          ? args.topology
          : 'hybrid_tailscale_split';
      const aiEngine: AiEngineMode =
        args.aiEngine === 'ollama_gguf' || args.aiEngine === 'gemini_hybrid'
          ? args.aiEngine
          : 'vllm_fp8_awq';
      const domain = typeof args.domain === 'string' ? args.domain : 'studio.example.com';
      const bundle = generateVmProductInfraBundle({
        provider,
        topology,
        aiEngine,
        domain,
        probe: {
          hostname: 'frontier-vm-01',
          cpuArch: 'x86_64',
          cpuCoresPhysical: 4,
          cpuCoresLogical: 8,
          ramTotalMb: 16384,
          diskFreeGb: 160,
          gpuVendor: 'none',
          gpuCount: 0,
          gpuVramPerCardMb: 0,
          tailscaleGpuUrl: topology === 'hybrid_tailscale_split' ? 'http://100.64.0.42:8000' : '',
          tailscaleWorkerVramMb: 24576,
        },
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(bundle, null, 2) }],
          isError: false,
        },
      };
    }

    const res = executeStudioTool(toolName, args, model);
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        isError: !res.ok,
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unsupported MCP JSON-RPC method: ${method}` },
  };
}

export function buildMcpClientConfig(origin = 'http://localhost:3000'): Record<string, unknown> {
  return {
    mcpServers: {
      'frontier-super-studio': {
        transport: 'streamable-http',
        url: `${origin}/api/mcp`,
        headers: {
          'Content-Type': 'application/json',
        },
      },
    },
  };
}

export const MCP_SAMPLE_REQUESTS: Array<{ label: string; payload: JsonRpcRequest }> = [
  {
    label: 'initialize',
    payload: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'studio-inspector' } } },
  },
  {
    label: 'tools/list',
    payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  },
  {
    label: 'tools/call · deep_research_run',
    payload: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'deep_research_run',
        arguments: {
          topic: 'Hybrid Gateway Hardening',
          sourceScope: 'allowlisted_docs',
        },
      },
    },
  },
  {
    label: 'tools/call · osint_wrapper_run',
    payload: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'osint_wrapper_run',
        arguments: {
          topic: 'CVE-2026-10421 Container & Metadata Check',
          sourceScope: 'allowlisted_docs',
        },
      },
    },
  },
  {
    label: 'tools/call · sandbox_run_preset',
    payload: {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'sandbox_run_preset',
        arguments: {
          presetId: 'pytest-multi-file',
          concurrency: 2,
        },
      },
    },
  },
  {
    label: 'resources/read · allowlist hosts',
    payload: {
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/read',
      params: { uri: 'policy://allowlist/hosts' },
    },
  },
];
