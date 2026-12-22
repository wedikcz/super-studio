/**
 * Autonomous Deep Research & Superintelligence Reasoning Pipeline.
 * Combines iterative Multi-Hop GraphRAG retrieval, Autonomous OSINT Wrappers,
 * Best-of-N Tree-of-Thoughts Critic verification, and actionable Remediation Plans.
 */

import {
  SEED_GRAPHRAG_DOCS,
  queryGraphRag,
  type GraphChunk,
  type GraphRagDoc,
} from './graphRag.ts';
import { mergeDynamicGraph } from './graphExpansion.ts';
import {
  executeOsintWrapperSuite,
  type OsintWrapperId,
  type OsintWrapperSuiteResult,
} from './osintWrappers.ts';
import { computeCompositeScore } from './reasoning.ts';

export interface ResearchStrategyCandidate {
  id: string;
  title: string;
  actionType: 'canvas_harden' | 'superlam_dag' | 'policy_lock';
  rationale: string;
  correctness: number;
  evidenceScore: number;
  simplicity: number;
  compositeScore: number;
  isWinner: boolean;
}

export interface DeepResearchDossier {
  dossierId: string;
  topic: string;
  hopCount: number;
  sourceScope: 'offline_intel' | 'allowlisted_docs';
  osintSuite: OsintWrapperSuiteResult;
  hop1Chunks: GraphChunk[];
  hop2Chunks: GraphChunk[];
  mergedEntityCount: number;
  mergedEdgeCount: number;
  strategies: ResearchStrategyCandidate[];
  winnerStrategy: ResearchStrategyCandidate;
  executiveBrief: string;
  recommendedCanvasInstruction: string;
  recommendedMissionObjective: string;
  generatedAt: string;
}

export interface DeepResearchInput {
  topic: string;
  rawIntel: string;
  docs?: GraphRagDoc[];
  selectedWrappers?: OsintWrapperId[];
  sourceScope?: 'offline_intel' | 'allowlisted_docs';
}

/**
 * Runs the 2-hop autonomous Deep Research pipeline across GraphRAG + OSINT wrappers + Best-of-N Critic.
 */
export function runAutonomousDeepResearch(input: DeepResearchInput): DeepResearchDossier {
  const cleanTopic = input.topic.trim().slice(0, 140) || 'Hybrid Architecture & Security Triage';
  const cleanIntel = input.rawIntel.trim().slice(0, 24_000) || cleanTopic;
  const sourceScope = input.sourceScope === 'allowlisted_docs' ? 'allowlisted_docs' : 'offline_intel';

  // Hop 1: Execute selected defensive OSINT tool wrappers + build graph expansion delta
  const osintSuite = executeOsintWrapperSuite(
    cleanTopic,
    cleanIntel,
    input.selectedWrappers,
    sourceScope
  );

  // Merge expanded sourceDoc into working GraphRAG corpus for Hop 1 + Hop 2 retrieval
  const workingDocs = [osintSuite.sourceDoc, ...(input.docs && input.docs.length > 0 ? input.docs : SEED_GRAPHRAG_DOCS)];
  const hop1Result = queryGraphRag(workingDocs, `${cleanTopic} ${cleanIntel.slice(0, 240)}`, 'mix', 4);

  // Hop 2: Query using autonomous follow-up query discovered by coverage gap analysis
  const followUpQuery = osintSuite.coverage.followUpQueries[0] || cleanTopic;
  const hop2Raw = queryGraphRag(workingDocs, followUpQuery, 'hybrid', 4);
  const hop1Ids = new Set(hop1Result.chunks.map((c) => c.id));
  const hop2Chunks = hop2Raw.chunks.filter((c) => !hop1Ids.has(c.id)).slice(0, 3);

  const mergedGraph = mergeDynamicGraph(
    hop1Result.entities,
    hop1Result.edges,
    osintSuite.newEntities,
    osintSuite.newEdges,
    24
  );

  // Best-of-N Critic: evaluate remediation strategies deterministically
  const hasCve = osintSuite.indicators.some((i) => i.type === 'cve');
  const hasMetadataRisk = osintSuite.indicators.some((i) => i.scope === 'metadata');
  const hasSbom = osintSuite.sbomAlerts.length > 0;

  const rawCandidates: Array<Omit<ResearchStrategyCandidate, 'compositeScore' | 'isWinner'>> = [
    {
      id: 'strat-canvas-harden',
      title: 'Atomic Canvas Hardening & Non-Root Container Patch',
      actionType: 'canvas_harden',
      rationale: hasCve || hasSbom
        ? `Addresses ${osintSuite.indicators.filter((i) => i.type === 'cve').length} CVE / SBOM audit finding(s) via pinned non-root Dockerfile + Tailscale ACL docs.`
        : 'Hardens workspace containers with non-root user and zero-egress notice.',
      correctness: hasCve || hasSbom ? 0.94 : 0.88,
      evidenceScore: Math.min(0.96, 0.72 + osintSuite.matchedRunbooks.length * 0.08),
      simplicity: 0.9,
    },
    {
      id: 'strat-superlam-dag',
      title: 'Dispatch Policy-Gated SuperLAM Verification DAG',
      actionType: 'superlam_dag',
      rationale: hasMetadataRisk
        ? 'Executes parallel Researcher + Adversary + T4 Metadata Guard + Builder Jest/Pytest verification across waves.'
        : 'Runs full multi-agent DAG wave verification with human T2+ approval gates.',
      correctness: hasMetadataRisk ? 0.96 : 0.89,
      evidenceScore: Math.min(0.95, 0.74 + hop1Result.chunks.length * 0.05),
      simplicity: 0.82,
    },
    {
      id: 'strat-policy-lock',
      title: 'Strict Zero-Egress Network & Allowlist Freeze',
      actionType: 'policy_lock',
      rationale: 'Locks external egress to offline_intel and isolates non-allowlisted advisory references.',
      correctness: 0.86,
      evidenceScore: 0.81,
      simplicity: 0.95,
    },
  ];

  const scored = rawCandidates.map((cand) => ({
    ...cand,
    compositeScore: computeCompositeScore(cand.correctness, cand.evidenceScore, cand.simplicity, 0.95),
    isWinner: false,
  }));
  scored.sort((a, b) => b.compositeScore - a.compositeScore);
  if (scored[0]) scored[0].isWinner = true;

  const winner = scored[0];
  const hotspotLabel = osintSuite.coverage.hotspots[0]?.label ?? cleanTopic;
  const executiveBrief = [
    `2-Hop Deep Research across ${workingDocs.length} GraphRAG documents synthesized ${mergedGraph.entities.length} entities and ${mergedGraph.edges.length} edges.`,
    `OSINT wrappers (${osintSuite.wrapperRuns.filter((w) => w.status === 'completed').length}/${osintSuite.wrapperRuns.length} completed) extracted ${osintSuite.indicators.length} defanged indicator(s) and flagged ${osintSuite.coverage.coverageGaps.length} coverage gap(s) centered around "${hotspotLabel}".`,
    `Best-of-N Critic selected "${winner.title}" (${(winner.compositeScore * 100).toFixed(0)}% score).`,
  ].join(' ');

  return {
    dossierId: `dossier-${Date.now()}`,
    topic: cleanTopic,
    hopCount: 2,
    sourceScope,
    osintSuite,
    hop1Chunks: hop1Result.chunks,
    hop2Chunks,
    mergedEntityCount: mergedGraph.entities.length,
    mergedEdgeCount: mergedGraph.edges.length,
    strategies: scored,
    winnerStrategy: winner,
    executiveBrief,
    recommendedCanvasInstruction: `Harden infrastructure and docs to mitigate ${osintSuite.indicators.filter((i) => i.type === 'cve').map((i) => i.defanged).join(', ') || cleanTopic}: enforce non-root USER in infra/Dockerfile, document zero-egress ACLs, and update index.html posture card.`,
    recommendedMissionObjective: `Verify and mitigate ${cleanTopic}: run GraphRAG OSINT checks, workspace SAST scan, parallel sandbox tests, and enforce T4 metadata SSRF blocking.`,
    generatedAt: new Date().toISOString(),
  };
}
