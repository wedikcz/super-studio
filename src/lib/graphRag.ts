export type LightRagMode = 'local' | 'global' | 'hybrid' | 'mix' | 'naive';

export interface GraphChunk {
  id: string;
  documentId: string;
  text: string;
  tokenCount: number;
  denseScore: number;
  sparseScore: number;
  rerankScore: number;
}

export interface GraphEntity {
  id: string;
  label: string;
  type: 'service' | 'model' | 'network' | 'policy' | 'cve' | 'indicator' | 'concept';
  mentions: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  relation: string;
  weight: number;
}

export interface GraphRagDoc {
  id: string;
  title: string;
  content: string;
  addedAt: string;
}

export interface GraphQueryResult {
  mode: LightRagMode;
  chunks: GraphChunk[];
  entities: GraphEntity[];
  edges: GraphEdge[];
  elapsedMs: number;
}

const KNOWN_ENTITIES: Array<{ pattern: RegExp; id: string; label: string; type: GraphEntity['type'] }> = [
  { pattern: /\bcaddy\b/i, id: 'caddy', label: 'Caddy 2', type: 'service' },
  { pattern: /\bgateway|fastapi\b/i, id: 'gateway', label: 'FastAPI Gateway', type: 'service' },
  { pattern: /\blitellm\b/i, id: 'litellm', label: 'LiteLLM', type: 'service' },
  { pattern: /\blanggraph\b/i, id: 'langgraph', label: 'LangGraph Router', type: 'service' },
  { pattern: /\bqdrant\b/i, id: 'qdrant', label: 'Qdrant', type: 'service' },
  { pattern: /\blightrag\b/i, id: 'lightrag', label: 'LightRAG', type: 'service' },
  { pattern: /\bletta|memgpt\b/i, id: 'letta', label: 'Letta Memory', type: 'service' },
  { pattern: /\bsearxng\b/i, id: 'searxng', label: 'SearXNG', type: 'service' },
  { pattern: /\bcomfyui\b/i, id: 'comfyui', label: 'ComfyUI', type: 'service' },
  { pattern: /\bsemgrep|bandit|trivy|pip-audit|yara\b/i, id: 'defensive_audit', label: 'Defensive Audit Pod', type: 'policy' },
  { pattern: /\btailscale\b/i, id: 'tailscale', label: 'Tailscale Mesh', type: 'network' },
  { pattern: /\bedge_net|core_ai_net|rag_mem_net|sandbox_net|sec_audit_net\b/i, id: 'isolated_nets', label: 'Isolated Docker Nets', type: 'network' },
  { pattern: /\bqwen3?\b/i, id: 'qwen3', label: 'Qwen3 Weights', type: 'model' },
  { pattern: /\bbge-m3|bge-reranker\b/i, id: 'bge_m3', label: 'BGE-M3 + Reranker', type: 'model' },
  { pattern: /\bflux\.?1\b/i, id: 'flux1', label: 'FLUX.1', type: 'model' },
  { pattern: /\bwan\s*2\.1\b/i, id: 'wan21', label: 'Wan 2.1', type: 'model' },
  { pattern: /\bkokoro|f5-tts\b/i, id: 'kokoro', label: 'Kokoro-82M / F5-TTS', type: 'model' },
  { pattern: /\bcircuit breaker\b/i, id: 'circuit_breaker', label: 'Circuit Breaker', type: 'policy' },
  { pattern: /\bsqlite\s*wal\b/i, id: 'sqlite_wal', label: 'SQLite WAL Queue', type: 'concept' },
  { pattern: /\bopaque-origin|allow-same-origin\b/i, id: 'opaque_iframe', label: 'Opaque-Origin Iframe', type: 'policy' },
];

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function chunkDocument(doc: GraphRagDoc, maxChars: number = 420): Array<{ id: string; documentId: string; text: string; tokenCount: number }> {
  const paragraphs = doc.content
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: Array<{ id: string; documentId: string; text: string; tokenCount: number }> = [];
  let buf = '';
  let idx = 0;

  for (const para of paragraphs) {
    if (buf && buf.length + para.length + 2 > maxChars) {
      chunks.push({
        id: `${doc.id}-c${idx++}`,
        documentId: doc.id,
        text: buf,
        tokenCount: tokenize(buf).length,
      });
      buf = para;
    } else {
      buf = buf ? `${buf}\n\n${para}` : para;
    }
  }
  if (buf) {
    chunks.push({
      id: `${doc.id}-c${idx++}`,
      documentId: doc.id,
      text: buf,
      tokenCount: tokenize(buf).length,
    });
  }
  return chunks;
}

export function extractKnowledgeGraph(docs: GraphRagDoc[]): { entities: GraphEntity[]; edges: GraphEdge[] } {
  const entityMap = new Map<string, GraphEntity>();
  const edgeMap = new Map<string, GraphEdge>();

  for (const doc of docs) {
    const paragraphs = doc.content.split(/\n{2,}/).filter(Boolean);
    for (const para of paragraphs) {
      const matched: string[] = [];
      for (const spec of KNOWN_ENTITIES) {
        if (spec.pattern.test(para)) {
          matched.push(spec.id);
          const existing = entityMap.get(spec.id);
          if (existing) {
            existing.mentions += 1;
          } else {
            entityMap.set(spec.id, { id: spec.id, label: spec.label, type: spec.type, mentions: 1 });
          }
        }
      }
      // Co-occurrence relations within the same paragraph
      for (let i = 0; i < matched.length; i++) {
        for (let j = i + 1; j < matched.length; j++) {
          const [a, b] = matched[i] < matched[j] ? [matched[i], matched[j]] : [matched[j], matched[i]];
          const key = `${a}__${b}`;
          const existingEdge = edgeMap.get(key);
          if (existingEdge) {
            existingEdge.weight += 1;
          } else {
            edgeMap.set(key, { source: a, target: b, relation: 'connects_to', weight: 1 });
          }
        }
      }
    }
  }

  return {
    entities: Array.from(entityMap.values()).sort((a, b) => b.mentions - a.mentions),
    edges: Array.from(edgeMap.values()).sort((a, b) => b.weight - a.weight),
  };
}

export function queryGraphRag(
  docs: GraphRagDoc[],
  query: string,
  mode: LightRagMode = 'mix',
  topK: number = 5
): GraphQueryResult {
  const start = Date.now();
  const qTokens = new Set(tokenize(query));
  const rawChunks = docs.flatMap((d) => chunkDocument(d));

  const scoredChunks: GraphChunk[] = rawChunks.map((c) => {
    const cTokens = tokenize(c.text);
    const uniqueHits = new Set(cTokens.filter((t) => qTokens.has(t))).size;
    const termFreq = cTokens.filter((t) => qTokens.has(t)).length;
    const sparseScore = qTokens.size > 0 ? Number(Math.min(1, uniqueHits / qTokens.size).toFixed(3)) : 0;
    const denseScore = Number(Math.min(1, (termFreq / Math.max(4, cTokens.length)) * 3.8 + sparseScore * 0.45).toFixed(3));
    const modeBoost = mode === 'mix' || mode === 'hybrid' ? 0.08 : mode === 'global' ? 0.04 : 0;
    const rerankScore = Number(Math.min(1, denseScore * 0.5 + sparseScore * 0.42 + modeBoost).toFixed(3));

    return {
      ...c,
      denseScore,
      sparseScore,
      rerankScore,
    };
  });

  const ranked = scoredChunks.sort((a, b) => b.rerankScore - a.rerankScore).slice(0, topK);
  const fullGraph = extractKnowledgeGraph(docs);

  if (mode === 'naive') {
    return {
      mode,
      chunks: ranked,
      entities: [],
      edges: [],
      elapsedMs: Math.max(1, Date.now() - start),
    };
  }

  return {
    mode,
    chunks: ranked,
    entities: fullGraph.entities.slice(0, 14),
    edges: fullGraph.edges.filter((e) =>
      fullGraph.entities.slice(0, 14).some((n) => n.id === e.source) &&
      fullGraph.entities.slice(0, 14).some((n) => n.id === e.target)
    ),
    elapsedMs: Math.max(1, Date.now() - start),
  };
}

export const SEED_GRAPHRAG_DOCS: GraphRagDoc[] = [
  {
    id: 'doc-topology',
    title: 'Hybrid VPS + Tailscale Topology',
    addedAt: '2026-12-21T15:10:00.000Z',
    content: `Caddy 2 terminates TLS on edge_net and forwards client hints to the FastAPI Gateway. Internal networks (core_ai_net, rag_mem_net, sandbox_net, sec_audit_net) forbid outbound internet egress.

The FastAPI Gateway invokes LiteLLM and the LangGraph Router to orchestrate Qwen3 weights locally on CPU or remotely on the Tailscale Mesh GPU worker.

When the Tailscale Mesh GPU worker disconnects, the Circuit Breaker opens after three failures and routes chat to local Qwen3 CPU while queueing ComfyUI FLUX.1 and Wan 2.1 jobs in the SQLite WAL Queue.`,
  },
  {
    id: 'doc-rag',
    title: 'Hierarchical GraphRAG & Memory',
    addedAt: '2026-12-21T15:20:00.000Z',
    content: `Qdrant stores hybrid dense and sparse vectors computed by BGE-M3 + Reranker to avoid expensive multi-million-token KV caches.

LightRAG extracts entity-relation graphs over documents ingested from SearXNG while Letta Memory preserves persistent project blocks across sessions.`,
  },
  {
    id: 'doc-security',
    title: 'Defensive Security & Sandboxing',
    addedAt: '2026-12-21T15:30:00.000Z',
    content: `The Defensive Audit Pod runs Semgrep, Bandit, Trivy, pip-audit, and YARA inside sec_audit_net with read-only mounts (/workspace:ro) and cap_drop ALL.

Every live HTML and React preview renders inside an opaque-origin iframe omitting allow-same-origin, protecting session state and local storage from untrusted preview scripts. Kokoro-82M / F5-TTS handles local voice synthesis on CPU or GPU.`,
  },
];
