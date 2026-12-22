import type { IntentClassification, IntentType, WorkerRole } from './contracts';

interface IntentRule {
  intent: IntentType;
  worker: WorkerRole;
  modelAlias: string;
  requiresGpu: boolean;
  requiresApproval: boolean;
  fallbackBehavior: string;
  keywords: RegExp;
  baseComplexity: number;
}

const INTENT_RULES: IntentRule[] = [
  {
    intent: 'defensive_audit',
    worker: 'defensive_audit',
    modelAlias: 'llm-reasoning',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Queue locally inside read-only container mount; never widen permissions',
    keywords: /\b(semgrep|bandit|ruff|pip-audit|trivy|sbom|cyclonedx|yara|sast|static analysis|audit|cwe|hardening|security scan|dockerfile audit)\b/i,
    baseComplexity: 0.72,
  },
  {
    intent: 'notebooklm_podcast',
    worker: 'tts_kokoro',
    modelAlias: 'llm-fast',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Deliver two-host script transcript and queue Kokoro MP3 stitch',
    keywords: /\b(podcast|audio overview|notebooklm|two[- ]host|dialogue script|mp3 summary)\b/i,
    baseComplexity: 0.68,
  },
  {
    intent: 'code_canvas',
    worker: 'code_sandbox',
    modelAlias: 'llm-reasoning',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Return static artifact and unified diff patch without executing sandbox tests',
    keywords: /\b(html|react|tailwind|canvas|artifact|mermaid|svg|component|diff|patch|pytest|refactor|build a page|dashboard ui)\b/i,
    baseComplexity: 0.65,
  },
  {
    intent: 'deep_research',
    worker: 'graphrag',
    modelAlias: 'llm-fast',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Fall back to Qdrant dense-only retrieval if LightRAG KG extraction is busy',
    keywords: /\b(research|graphrag|lightrag|qdrant|bge-m3|rerank|searxng|crawl4ai|cite|literature|compare papers|knowledge graph)\b/i,
    baseComplexity: 0.74,
  },
  {
    intent: 'media_video',
    worker: 'media_comfyui',
    modelAlias: 'wan21-t2v',
    requiresGpu: true,
    requiresApproval: false,
    fallbackBehavior: 'Queue video job in SQLite WAL until Tailscale GPU worker reconnects',
    keywords: /\b(video|wan\s*2\.1|i2v|t2v|animate|720p clip|comfyui video)\b/i,
    baseComplexity: 0.85,
  },
  {
    intent: 'media_image',
    worker: 'media_comfyui',
    modelAlias: 'flux1-schnell',
    requiresGpu: true,
    requiresApproval: false,
    fallbackBehavior: 'Queue image job in SQLite WAL with Retry-After: 60',
    keywords: /\b(generate image|flux|flux\.1|illustration|render image|comfyui image|poster)\b/i,
    baseComplexity: 0.6,
  },
  {
    intent: 'media_audio',
    worker: 'tts_kokoro',
    modelAlias: 'kokoro-82m',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Degrade f5_tts → kokoro_82m CPU synthesis',
    keywords: /\b(tts|voice|speak|narrate|kokoro|f5-tts|whisper|audio clip)\b/i,
    baseComplexity: 0.45,
  },
  {
    intent: 'web_desktop_lam',
    worker: 'lam_browser',
    modelAlias: 'qwen3-vl-8b',
    requiresGpu: false,
    requiresApproval: true,
    fallbackBehavior: 'Pause with awaiting_approval gate for mutations',
    keywords: /\b(browser-use|ui-tars|click button|browse site|fill form|automate browser|vnc)\b/i,
    baseComplexity: 0.8,
  },
  {
    intent: 'memory_manage',
    worker: 'memory',
    modelAlias: 'llm-fast',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Reject destructive deletes cleanly without mutating Letta blocks',
    keywords: /\b(remember|memory|letta|memgpt|save note|recall|workspace context)\b/i,
    baseComplexity: 0.35,
  },
  {
    intent: 'system_ops',
    worker: 'backup_daemon',
    modelAlias: 'llm-fast',
    requiresGpu: false,
    requiresApproval: true,
    fallbackBehavior: 'Return read-only status report; require HITL approval for restores',
    keywords: /\b(backup|restore|restic|snapshot|circuit breaker|health|tailscale|docker-compose|auto_profiler|model_sync|deploy)\b/i,
    baseComplexity: 0.55,
  },
  {
    intent: 'deep_thinking',
    worker: 'llm_reasoning',
    modelAlias: 'llm-reasoning',
    requiresGpu: false,
    requiresApproval: false,
    fallbackBehavior: 'Reduce ToT budget (branches=2, depth=1) on local CPU',
    keywords: /\b(prove|architect|tree of thoughts|best-of-n|trade-?off|root cause|distributed|theorem|deep analysis|step by step|design system)\b/i,
    baseComplexity: 0.88,
  },
];

export function classifyIntent(prompt: string, deepThinkingEnabled: boolean): IntentClassification {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return {
      primaryIntent: 'fast_chat',
      confidence: 0.5,
      requiresGpuWorker: false,
      requiresApproval: false,
      complexityScore: 0.2,
      suggestedModelAlias: 'gemini-helium',
      primaryWorker: 'llm_fast',
      fallbackBehavior: 'Direct fast chat response',
      rationale: 'Empty input defaults to fast_chat',
    };
  }

  for (const rule of INTENT_RULES) {
    if (rule.keywords.test(trimmed)) {
      const confidence = Math.min(0.96, 0.72 + (trimmed.length > 60 ? 0.14 : 0.08));
      return {
        primaryIntent: rule.intent,
        confidence: Number(confidence.toFixed(2)),
        requiresGpuWorker: rule.requiresGpu,
        requiresApproval: rule.requiresApproval,
        complexityScore: Number(
          Math.min(0.98, deepThinkingEnabled ? Math.max(rule.baseComplexity, 0.82) : rule.baseComplexity).toFixed(2)
        ),
        suggestedModelAlias: rule.modelAlias,
        primaryWorker: rule.worker,
        fallbackBehavior: rule.fallbackBehavior,
        rationale: `Matched semantic rule for ${rule.intent} routed to ${rule.worker}`,
      };
    }
  }

  if (deepThinkingEnabled || trimmed.length > 260) {
    return {
      primaryIntent: 'deep_thinking',
      confidence: 0.82,
      requiresGpuWorker: false,
      requiresApproval: false,
      complexityScore: 0.82,
      suggestedModelAlias: 'gemini-helium (high thinking)',
      primaryWorker: 'llm_reasoning',
      fallbackBehavior: 'Degrade thinking depth gracefully if budget exceeded',
      rationale: deepThinkingEnabled
        ? 'High thinking toggle active — routed to deep reasoning path'
        : 'Long prompt routed to deep reasoning path',
    };
  }

  return {
    primaryIntent: 'fast_chat',
    confidence: 0.78,
    requiresGpuWorker: false,
    requiresApproval: false,
    complexityScore: 0.3,
    suggestedModelAlias: 'gemini-helium',
    primaryWorker: 'llm_fast',
    fallbackBehavior: 'Local CPU fallback Qwen3-4B/8B GGUF',
    rationale: 'Standard executive query routed to fast_chat',
  };
}
