/**
 * Autonomous Defensive OSINT Tool Integration Wrappers.
 * Zero offensive recon or arbitrary scanning — enforces strict T0/T1 read-only postures,
 * offline defanging, SBOM/CVE correlation, and allowlist-only documentation hygiene.
 */

import {
  extractAndDefangIndicators,
  searchDefensiveRunbooks,
  type DefensiveRunbook,
  type ExtractedIndicator,
} from './defensiveKnowledge.ts';
import {
  ALLOWED_RESEARCH_HOSTS,
  buildOsintGraphExpansion,
  isAllowlistedResearchHost,
  type ExpandedEdge,
  type ExpandedEntity,
} from './graphExpansion.ts';
import type { GraphRagDoc } from './graphRag.ts';
import type { PolicyTier } from './superAgentDag.ts';

export type OsintWrapperId =
  | 'ioc_defang_normalizer'
  | 'cve_advisory_correlator'
  | 'sbom_hash_verifier'
  | 'allowlisted_docs_resolver'
  | 'graphrag_delta_linker';

export interface OsintWrapperDefinition {
  id: OsintWrapperId;
  name: string;
  tier: PolicyTier;
  egressMode: 'zero_egress' | 'allowlist_read_only';
  purpose: string;
}

export const OSINT_WRAPPER_CATALOG: OsintWrapperDefinition[] = [
  {
    id: 'ioc_defang_normalizer',
    name: 'IOC Defang & Metadata Sentinel',
    tier: 'T0',
    egressMode: 'zero_egress',
    purpose: 'Extracts and defangs CVEs, SHA-256/MD5 hashes, URLs, and IPv4 ranges; flags RFC1918 and cloud metadata SSRF risks.',
  },
  {
    id: 'cve_advisory_correlator',
    name: 'CVE & Defensive Runbook Correlator',
    tier: 'T0',
    egressMode: 'zero_egress',
    purpose: 'Binds extracted CVE identifiers and infrastructure components to curated DevSecOps remediation runbooks.',
  },
  {
    id: 'sbom_hash_verifier',
    name: 'SBOM Checksum & Pinning Auditor',
    tier: 'T0',
    egressMode: 'zero_egress',
    purpose: 'Audits cryptographic artifact hashes, unpinned :latest image tags, and reproducible lockfile references.',
  },
  {
    id: 'allowlisted_docs_resolver',
    name: 'Allowlisted Advisory Host Guard',
    tier: 'T1',
    egressMode: 'allowlist_read_only',
    purpose: 'Filters public advisory URLs strictly against ALLOWED_RESEARCH_HOSTS while dropping non-allowlisted or internal targets.',
  },
  {
    id: 'graphrag_delta_linker',
    name: 'Dynamic GraphRAG Delta Linker',
    tier: 'T0',
    egressMode: 'zero_egress',
    purpose: 'Projects extracted IOCs, advisories, and mitigations into typed LightRAG entities and weighted knowledge graph edges.',
  },
];

export interface OsintWrapperRunRecord {
  wrapperId: OsintWrapperId;
  name: string;
  tier: PolicyTier;
  status: 'completed' | 'degraded' | 'skipped';
  durationMs: number;
  findingsCount: number;
  summary: string;
  details: string[];
}

export interface GraphCoverageAnalysis {
  hotspots: Array<{ id: string; label: string; type: string; degree: number }>;
  coverageGaps: Array<{ entityId: string; label: string; type: string; reason: string }>;
  followUpQueries: string[];
}

export interface OsintWrapperSuiteResult {
  topic: string;
  sourceScope: 'offline_intel' | 'allowlisted_docs';
  sourceDoc: GraphRagDoc;
  indicators: ExtractedIndicator[];
  matchedRunbooks: DefensiveRunbook[];
  allowlistedUrls: string[];
  rejectedUrls: string[];
  sbomAlerts: string[];
  newEntities: ExpandedEntity[];
  newEdges: ExpandedEdge[];
  wrapperRuns: OsintWrapperRunRecord[];
  coverage: GraphCoverageAnalysis;
  summary: string;
  generatedAt: string;
}

/**
 * Analyzes topological degree hotspots and detects high-risk entities (CVEs / metadata IOCs)
 * lacking an explicit mitigating policy edge, generating autonomous multi-hop research follow-ups.
 */
export function analyzeGraphHotspotsAndGaps(
  entities: ExpandedEntity[],
  edges: ExpandedEdge[]
): GraphCoverageAnalysis {
  const degreeMap = new Map<string, number>();
  const mitigatedTargets = new Set<string>();

  for (const e of entities) {
    degreeMap.set(e.id, 0);
  }
  for (const edge of edges) {
    degreeMap.set(edge.source, (degreeMap.get(edge.source) ?? 0) + 1);
    degreeMap.set(edge.target, (degreeMap.get(edge.target) ?? 0) + 1);
    if (edge.relation === 'mitigates' || edge.relation === 'enforces') {
      mitigatedTargets.add(edge.target);
      mitigatedTargets.add(edge.source);
    }
  }

  const hotspots = entities
    .map((e) => ({
      id: e.id,
      label: e.label,
      type: e.type,
      degree: degreeMap.get(e.id) ?? 0,
    }))
    .sort((a, b) => b.degree - a.degree)
    .slice(0, 4);

  const policyCount = entities.filter((e) => e.type === 'policy').length;
  const coverageGaps: GraphCoverageAnalysis['coverageGaps'] = [];
  const followUpQueries: string[] = [];

  for (const entity of entities) {
    const isRiskNode = entity.type === 'cve' || (entity.type === 'indicator' && entity.scope === 'metadata');
    if (!isRiskNode) continue;
    const hasMitigation = mitigatedTargets.size > 0 && policyCount > 0;
    if (!hasMitigation || entity.scope === 'metadata') {
      const reason =
        entity.scope === 'metadata'
          ? 'Cloud metadata SSRF risk requires explicit egress-deny policy verification.'
          : 'CVE node requires linked lockfile/SBOM verification runbook.';
      coverageGaps.push({
        entityId: entity.id,
        label: entity.label,
        type: entity.type,
        reason,
      });
      followUpQueries.push(
        entity.scope === 'metadata'
          ? `Zero-egress SSRF metadata egress policy for ${entity.label}`
          : `Remediation lockfile & container hardening controls for ${entity.label}`
      );
    }
  }

  if (followUpQueries.length === 0 && hotspots[0]) {
    followUpQueries.push(`Circuit breaker & defensive hardening verification around ${hotspots[0].label}`);
  }

  return {
    hotspots,
    coverageGaps: coverageGaps.slice(0, 5),
    followUpQueries: Array.from(new Set(followUpQueries)).slice(0, 3),
  };
}

/**
 * Executes selected autonomous defensive OSINT wrappers sequentially with strict safety bounds,
 * returning structured per-wrapper telemetry and merged knowledge graph deltas.
 */
export function executeOsintWrapperSuite(
  topic: string,
  rawIntel: string,
  selectedWrappers?: OsintWrapperId[],
  sourceScope: 'offline_intel' | 'allowlisted_docs' = 'offline_intel'
): OsintWrapperSuiteResult {
  const activeSet = new Set<OsintWrapperId>(
    selectedWrappers && selectedWrappers.length > 0
      ? selectedWrappers
      : OSINT_WRAPPER_CATALOG.map((w) => w.id)
  );
  const cleanTopic = topic.trim().slice(0, 140) || 'Defensive Intelligence Brief';
  const cleanIntel = rawIntel.trim().slice(0, 24_000) || cleanTopic;
  const combined = `${cleanTopic}\n${cleanIntel}`;
  const wrapperRuns: OsintWrapperRunRecord[] = [];

  // Extract indicators once cleanly so downstream wrappers work even if ioc_defang_normalizer is deselected
  const extractedAll = extractAndDefangIndicators(combined);

  // Wrapper 1: IOC Defang & Metadata Sentinel
  let indicators: ExtractedIndicator[] = [];
  if (activeSet.has('ioc_defang_normalizer')) {
    const t0 = Date.now();
    indicators = extractedAll;
    const metaCount = indicators.filter((i) => i.scope === 'metadata').length;
    wrapperRuns.push({
      wrapperId: 'ioc_defang_normalizer',
      name: 'IOC Defang & Metadata Sentinel',
      tier: 'T0',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - t0),
      findingsCount: indicators.length,
      summary: `Defanged ${indicators.length} IOC(s) (${metaCount} metadata SSRF risk).`,
      details: indicators.slice(0, 5).map((i) => `[${i.type.toUpperCase()}] ${i.defanged} (${i.scope})`),
    });
  } else {
    wrapperRuns.push({
      wrapperId: 'ioc_defang_normalizer',
      name: 'IOC Defang & Metadata Sentinel',
      tier: 'T0',
      status: 'skipped',
      durationMs: 0,
      findingsCount: 0,
      summary: 'Skipped by operator wrapper selection.',
      details: [],
    });
  }

  // Wrapper 2: CVE & Runbook Correlator
  let matchedRunbooks: DefensiveRunbook[] = [];
  if (activeSet.has('cve_advisory_correlator')) {
    const t0 = Date.now();
    const cves = extractedAll.filter((i) => i.type === 'cve');
    const hint = cves.length > 0 ? 'cve' : extractedAll.some((i) => i.scope === 'metadata') ? 'metadata' : cleanTopic;
    matchedRunbooks = searchDefensiveRunbooks(hint).slice(0, 4);
    wrapperRuns.push({
      wrapperId: 'cve_advisory_correlator',
      name: 'CVE & Defensive Runbook Correlator',
      tier: 'T0',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - t0),
      findingsCount: cves.length + matchedRunbooks.length,
      summary: `Correlated ${cves.length} CVE(s) with ${matchedRunbooks.length} defensive runbook(s).`,
      details: [
        ...cves.map((c) => `CVE matched: ${c.defanged}`),
        ...matchedRunbooks.map((r) => `Runbook: ${r.title} (${r.id})`),
      ].slice(0, 6),
    });
  } else {
    wrapperRuns.push({
      wrapperId: 'cve_advisory_correlator',
      name: 'CVE & Defensive Runbook Correlator',
      tier: 'T0',
      status: 'skipped',
      durationMs: 0,
      findingsCount: 0,
      summary: 'Skipped by operator wrapper selection.',
      details: [],
    });
  }

  // Wrapper 3: SBOM Checksum & Pinning Auditor
  const sbomAlerts: string[] = [];
  if (activeSet.has('sbom_hash_verifier')) {
    const t0 = Date.now();
    const hashes = extractedAll.filter((i) => i.type === 'sha256' || i.type === 'md5');
    if (/:latest\b/i.test(combined) || /\bunpinned\b/i.test(combined)) {
      sbomAlerts.push('Unpinned container reference flagged — pin base image by @sha256 digest.');
    }
    if (!/\b(sbom|cyclonedx|spdx|sha-?256|uv\.lock|package-lock)\b/i.test(combined) && hashes.length === 0) {
      sbomAlerts.push('No SHA-256 checksum or CycloneDX/SPDX SBOM attestation cited in brief.');
    }
    for (const h of hashes) {
      sbomAlerts.push(`Verified ${h.type.toUpperCase()} checksum format: ${h.raw.slice(0, 14)}…`);
    }
    wrapperRuns.push({
      wrapperId: 'sbom_hash_verifier',
      name: 'SBOM Checksum & Pinning Auditor',
      tier: 'T0',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - t0),
      findingsCount: sbomAlerts.length,
      summary: `Audited ${hashes.length} artifact digest(s) & ${sbomAlerts.length} supply-chain check(s).`,
      details: sbomAlerts,
    });
  } else {
    wrapperRuns.push({
      wrapperId: 'sbom_hash_verifier',
      name: 'SBOM Checksum & Pinning Auditor',
      tier: 'T0',
      status: 'skipped',
      durationMs: 0,
      findingsCount: 0,
      summary: 'Skipped by operator wrapper selection.',
      details: [],
    });
  }

  // Wrapper 4: Allowlisted Advisory Host Guard
  const allowlistedUrls: string[] = [];
  const rejectedUrls: string[] = [];
  if (activeSet.has('allowlisted_docs_resolver')) {
    const t0 = Date.now();
    const urlIndicators = extractedAll.filter((i) => i.type === 'url');
    for (const u of urlIndicators) {
      const check = isAllowlistedResearchHost(u.raw);
      if (check.allowed) allowlistedUrls.push(u.defanged);
      else rejectedUrls.push(u.defanged);
    }
    wrapperRuns.push({
      wrapperId: 'allowlisted_docs_resolver',
      name: 'Allowlisted Advisory Host Guard',
      tier: 'T1',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - t0),
      findingsCount: allowlistedUrls.length + rejectedUrls.length,
      summary: `${allowlistedUrls.length} allowlisted URL(s) verified · ${rejectedUrls.length} non-allowlisted URL(s) isolated (${sourceScope}).`,
      details: [
        ...allowlistedUrls.map((u) => `ALLOW (${ALLOWED_RESEARCH_HOSTS.length} hosts): ${u}`),
        ...rejectedUrls.map((u) => `ISOLATE (non-allowlist): ${u}`),
      ],
    });
  } else {
    wrapperRuns.push({
      wrapperId: 'allowlisted_docs_resolver',
      name: 'Allowlisted Advisory Host Guard',
      tier: 'T1',
      status: 'skipped',
      durationMs: 0,
      findingsCount: 0,
      summary: 'Skipped by operator wrapper selection.',
      details: [],
    });
  }

  // Wrapper 5: Dynamic GraphRAG Delta Linker
  const tGraph = Date.now();
  const baseExpansion = buildOsintGraphExpansion(cleanTopic, cleanIntel, sourceScope);
  const coverage = analyzeGraphHotspotsAndGaps(baseExpansion.newEntities, baseExpansion.newEdges);

  if (activeSet.has('graphrag_delta_linker')) {
    wrapperRuns.push({
      wrapperId: 'graphrag_delta_linker',
      name: 'Dynamic GraphRAG Delta Linker',
      tier: 'T0',
      status: 'completed',
      durationMs: Math.max(1, Date.now() - tGraph),
      findingsCount: baseExpansion.newEntities.length + baseExpansion.newEdges.length,
      summary: `Expanded +${baseExpansion.newEntities.length} entities, +${baseExpansion.newEdges.length} edges, ${coverage.coverageGaps.length} risk gap(s).`,
      details: coverage.hotspots.map((h) => `Hotspot: ${h.label} (${h.type}, deg=${h.degree})`),
    });
  } else {
    wrapperRuns.push({
      wrapperId: 'graphrag_delta_linker',
      name: 'Dynamic GraphRAG Delta Linker',
      tier: 'T0',
      status: 'skipped',
      durationMs: 0,
      findingsCount: 0,
      summary: 'Skipped by operator wrapper selection.',
      details: [],
    });
  }

  return {
    topic: cleanTopic,
    sourceScope,
    sourceDoc: baseExpansion.sourceDoc,
    indicators: activeSet.has('ioc_defang_normalizer') ? indicators : [],
    matchedRunbooks: activeSet.has('cve_advisory_correlator') ? matchedRunbooks : [],
    allowlistedUrls: activeSet.has('allowlisted_docs_resolver') ? allowlistedUrls : [],
    rejectedUrls: activeSet.has('allowlisted_docs_resolver') ? rejectedUrls : [],
    sbomAlerts,
    newEntities: activeSet.has('graphrag_delta_linker') ? baseExpansion.newEntities : [],
    newEdges: activeSet.has('graphrag_delta_linker') ? baseExpansion.newEdges : [],
    wrapperRuns,
    coverage,
    summary: baseExpansion.summary,
    generatedAt: new Date().toISOString(),
  };
}
