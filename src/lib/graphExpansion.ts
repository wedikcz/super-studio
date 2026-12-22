/**
 * Autonomous Defensive OSINT Tool Integration & Dynamic Knowledge Graph Expansion Engine.
 * Strictly zero offensive recon / zero active target scanning — operates offline over pasted
 * bulletins, research briefs, logs, or explicitly allowlisted public documentation hosts.
 */

import {
  extractAndDefangIndicators,
  searchDefensiveRunbooks,
  type DefensiveRunbook,
  type ExtractedIndicator,
} from './defensiveKnowledge.ts';
import {
  extractKnowledgeGraph,
  type GraphEdge,
  type GraphEntity,
  type GraphRagDoc,
} from './graphRag.ts';

export const ALLOWED_RESEARCH_HOSTS = [
  'docs.tailscale.com',
  'owasp.org',
  'cisa.gov',
  'nvd.nist.gov',
  'osv.dev',
  'kubernetes.io',
  'fastapi.tiangolo.com',
  'qdrant.tech',
] as const;

export interface ExpandedEntity extends GraphEntity {
  sourceDocId: string;
  origin: 'deterministic_osint' | 'ai_synthesis';
  scope?: string;
}

export interface ExpandedEdge extends GraphEdge {
  sourceDocId: string;
  origin: 'deterministic_osint' | 'ai_synthesis';
}

export interface OsintGraphExpansionResult {
  topic: string;
  sourceDoc: GraphRagDoc;
  indicators: ExtractedIndicator[];
  matchedRunbooks: DefensiveRunbook[];
  newEntities: ExpandedEntity[];
  newEdges: ExpandedEdge[];
  summary: string;
  allowlistedSourcesChecked: string[];
  rejectedNonAllowlistUrls: string[];
  generatedAt: string;
}

function slugifyId(prefix: string, raw: string): string {
  return `${prefix}:${raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 48)}`;
}

/**
 * Checks whether a URL belongs to the strict read-only public documentation allowlist.
 */
export function isAllowlistedResearchHost(rawUrl: string): { allowed: boolean; host: string | null } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { allowed: false, host: null };
    }
    const host = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_RESEARCH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    return { allowed, host };
  } catch {
    return { allowed: false, host: null };
  }
}

/**
 * Runs deterministic defensive OSINT enrichment & produces dynamic knowledge graph nodes and edges.
 */
export function buildOsintGraphExpansion(
  topic: string,
  rawIntel: string,
  sourceScope: 'offline_intel' | 'allowlisted_docs' = 'offline_intel'
): OsintGraphExpansionResult {
  const cleanTopic = topic.trim().slice(0, 140) || 'Defensive Intelligence Brief';
  const cleanIntel = rawIntel.trim().slice(0, 24_000);
  const now = new Date().toISOString();
  const docId = `osint-${Date.now()}`;

  const indicators = extractAndDefangIndicators(`${cleanTopic}\n${cleanIntel}`);
  const keywordHint = indicators.some((i) => i.type === 'cve')
    ? 'cve'
    : indicators.some((i) => i.scope === 'metadata')
    ? 'metadata'
    : indicators.some((i) => i.type === 'sha256')
    ? 'sbom'
    : cleanTopic.split(/\s+/)[0] || 'ioc';
  const matchedRunbooks = searchDefensiveRunbooks(keywordHint).slice(0, 3);

  const allowlistedSourcesChecked = indicators
    .filter((i) => i.type === 'url')
    .filter((i) => isAllowlistedResearchHost(i.raw).allowed)
    .map((i) => i.defanged);

  const rejectedNonAllowlistUrls = indicators
    .filter((i) => i.type === 'url')
    .filter((i) => !isAllowlistedResearchHost(i.raw).allowed)
    .map((i) => i.defanged);

  const sourceDoc: GraphRagDoc = {
    id: docId,
    title: `OSINT Brief: ${cleanTopic}`,
    addedAt: now,
    content: [
      cleanIntel,
      indicators.length > 0
        ? `Defanged Indicators: ${indicators.map((i) => `[${i.type.toUpperCase()}] ${i.defanged} (${i.scope})`).join('; ')}.`
        : '',
      matchedRunbooks.length > 0
        ? `Matched Defensive Controls: ${matchedRunbooks.map((r) => r.title).join(', ')}.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  };

  // Extract baseline architecture entities mentioned in the brief
  const baseExtracted = extractKnowledgeGraph([sourceDoc]);
  const entityMap = new Map<string, ExpandedEntity>();
  const edgeMap = new Map<string, ExpandedEdge>();

  const addEntity = (entity: ExpandedEntity) => {
    if (!entityMap.has(entity.id)) entityMap.set(entity.id, entity);
  };
  const addEdge = (edge: ExpandedEdge) => {
    if (edge.source === edge.target) return;
    const key = `${edge.source}__${edge.relation}__${edge.target}`;
    if (!edgeMap.has(key)) edgeMap.set(key, edge);
  };

  for (const e of baseExtracted.entities) {
    addEntity({ ...e, sourceDocId: docId, origin: 'deterministic_osint' });
  }
  for (const edge of baseExtracted.edges) {
    addEdge({ ...edge, sourceDocId: docId, origin: 'deterministic_osint' });
  }

  // Anchor topic hub if not already matched
  const topicAnchorId = baseExtracted.entities[0]?.id ?? slugifyId('topic', cleanTopic);
  if (!entityMap.has(topicAnchorId)) {
    addEntity({
      id: topicAnchorId,
      label: cleanTopic.length > 26 ? `${cleanTopic.slice(0, 25)}…` : cleanTopic,
      type: 'concept',
      mentions: 1,
      sourceDocId: docId,
      origin: 'deterministic_osint',
    });
  }

  // Add CVE & Indicator nodes and typed semantic relations
  for (const ind of indicators.slice(0, 12)) {
    const isCve = ind.type === 'cve';
    const nodeId = slugifyId(isCve ? 'cve' : ind.type, ind.raw);
    const label =
      ind.type === 'sha256' || ind.type === 'md5'
        ? `${ind.type}:${ind.raw.slice(0, 10)}…`
        : ind.defanged.length > 28
        ? `${ind.defanged.slice(0, 27)}…`
        : ind.defanged;

    addEntity({
      id: nodeId,
      label,
      type: isCve ? 'cve' : 'indicator',
      mentions: 1,
      sourceDocId: docId,
      origin: 'deterministic_osint',
      scope: ind.scope,
    });

    addEdge({
      source: nodeId,
      target: topicAnchorId,
      relation: isCve
        ? 'affects_scope'
        : ind.scope === 'metadata'
        ? 'blocked_egress'
        : ind.scope === 'private_reserved'
        ? 'internal_ref'
        : 'references',
      weight: ind.scope === 'metadata' || isCve ? 3 : 2,
      sourceDocId: docId,
      origin: 'deterministic_osint',
    });
  }

  // Link matched defensive runbooks as policy nodes mitigating discovered CVEs/indicators
  for (const rb of matchedRunbooks) {
    const rbId = slugifyId('policy', rb.id);
    addEntity({
      id: rbId,
      label: rb.title.length > 26 ? `${rb.title.slice(0, 25)}…` : rb.title,
      type: 'policy',
      mentions: 1,
      sourceDocId: docId,
      origin: 'deterministic_osint',
    });
    addEdge({
      source: rbId,
      target: topicAnchorId,
      relation: 'mitigates',
      weight: 2,
      sourceDocId: docId,
      origin: 'deterministic_osint',
    });
  }

  const cveCount = indicators.filter((i) => i.type === 'cve').length;
  const metaCount = indicators.filter((i) => i.scope === 'metadata').length;
  const summaryParts = [
    `Extracted ${indicators.length} defanged indicator(s) (${cveCount} CVE, ${metaCount} metadata risk)`,
    `added ${entityMap.size} graph node(s) and ${edgeMap.size} typed edge(s)`,
    `matched ${matchedRunbooks.length} defensive runbook(s)`,
    sourceScope === 'allowlisted_docs'
      ? `checked ${allowlistedSourcesChecked.length} allowlisted doc reference(s)`
      : 'zero-egress offline enrichment',
  ];

  return {
    topic: cleanTopic,
    sourceDoc,
    indicators,
    matchedRunbooks,
    newEntities: Array.from(entityMap.values()),
    newEdges: Array.from(edgeMap.values()),
    summary: `${summaryParts.join(' · ')}.`,
    allowlistedSourcesChecked,
    rejectedNonAllowlistUrls,
    generatedAt: now,
  };
}

/**
 * Merges base extracted GraphRAG entities/edges with dynamically expanded OSINT nodes/edges
 * without duplicates and preserving mention weights.
 */
export function mergeDynamicGraph(
  baseEntities: GraphEntity[],
  baseEdges: GraphEdge[],
  extraEntities: ExpandedEntity[],
  extraEdges: ExpandedEdge[],
  maxNodes: number = 22
): { entities: GraphEntity[]; edges: GraphEdge[] } {
  const eMap = new Map<string, GraphEntity>();
  for (const e of baseEntities) {
    eMap.set(e.id, { ...e });
  }
  for (const e of extraEntities) {
    const existing = eMap.get(e.id);
    if (existing) {
      existing.mentions += Math.max(1, e.mentions);
    } else {
      eMap.set(e.id, { id: e.id, label: e.label, type: e.type, mentions: e.mentions });
    }
  }

  const entities = Array.from(eMap.values())
    .sort((a, b) => b.mentions - a.mentions)
    .slice(0, maxNodes);
  const validIds = new Set(entities.map((e) => e.id));

  const edgeMap = new Map<string, GraphEdge>();
  for (const edge of [...baseEdges, ...extraEdges]) {
    if (!validIds.has(edge.source) || !validIds.has(edge.target) || edge.source === edge.target) continue;
    const key = `${edge.source}__${edge.target}__${edge.relation}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight += edge.weight;
    } else {
      edgeMap.set(key, { source: edge.source, target: edge.target, relation: edge.relation, weight: edge.weight });
    }
  }

  return {
    entities,
    edges: Array.from(edgeMap.values()).sort((a, b) => b.weight - a.weight),
  };
}

export const SAMPLE_OSINT_BRIEF = `Advisory Intelligence Report — Hybrid Inference Gateway Hardening
CVE-2026-10421 flagged a privilege-escalation vector in unpinned FastAPI Gateway container images.
Artifact checksum to verify via CycloneDX SBOM: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
Outbound alert caught hitting cloud metadata endpoint http://169.254.169.254/latest/meta-data/ from Tailscale worker 100.64.0.42.
Verified remediation guides: https://docs.tailscale.com/kb/1018/acls and https://owasp.org/www-project-top-ten/
Qdrant and LightRAG must enforce zero-egress docker networks and run Semgrep + Trivy before promotion.`;
