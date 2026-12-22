/**
 * Pure Open-GenAI Multi-Superagent DAG & Policy-Gated LAM Action Engine.
 * Zero Node-only dependencies: runs identically in browser, server.ts, and node:test.
 */

export type AgentRoleId =
  | 'planner'
  | 'architect'
  | 'researcher'
  | 'builder'
  | 'adversary'
  | 'verifier'
  | 'lam_operator';

export type PolicyTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';

export type DagNodeStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'awaiting_approval'
  | 'blocked'
  | 'killed';

export type EvidenceStatus = 'supported' | 'unverified' | 'contradicted';

export interface LamActionSpec {
  actionType: 'navigate' | 'inspect' | 'screenshot' | 'wait' | 'click' | 'fill' | 'submit';
  targetUrl?: string;
  selector?: string;
  description: string;
}

export interface LamPolicyDecision {
  tier: PolicyTier;
  allowed: boolean;
  requiresApproval: boolean;
  blockedReason: string | null;
}

export interface DagTaskNode {
  id: string;
  role: AgentRoleId;
  title: string;
  description: string;
  modelAlias: string;
  dependsOn: string[];
  policyTier: PolicyTier;
  status: DagNodeStatus;
  outputSummary: string;
  lamAction?: LamActionSpec;
  lamPolicy?: LamPolicyDecision;
}

export interface EvidenceRecord {
  id: string;
  nodeId: string;
  claim: string;
  status: EvidenceStatus;
  source: string;
}

export interface SuperAgentMission {
  missionId: string;
  objective: string;
  networkScope: 'offline' | 'allowlist';
  allowlistedHosts: string[];
  nodes: DagTaskNode[];
  evidence: EvidenceRecord[];
  createdAt: string;
}

export const DEFAULT_LAM_ALLOWLIST = [
  'docs.tailscale.com',
  'qdrant.tech',
  'github.com',
  'owasp.org',
  'cheatsheetseries.owasp.org',
];

const BLOCKED_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /\.local$/i,
  /^\[?::1\]?$/,
];

const DESTRUCTIVE_ACTION_PATTERNS: RegExp[] = [
  /\b(delete\s+account|drop\s+table|rm\s+-rf|wire\s+transfer|exfiltrate|steal\s+token|dump\s+password|credential)\b/i,
];

/**
 * Evaluates a declarative LAM action against Frontier Super-Studio's T0–T4 Zero-Trust policy.
 * Never executes actions — strictly classifies safety, SSRF host confinement, and human approval gates.
 */
export function evaluateLamActionPolicy(
  action: LamActionSpec,
  networkScope: 'offline' | 'allowlist',
  allowlistedHosts: string[] = DEFAULT_LAM_ALLOWLIST
): LamPolicyDecision {
  const combinedText = `${action.description} ${action.selector ?? ''} ${action.targetUrl ?? ''}`;
  if (DESTRUCTIVE_ACTION_PATTERNS.some((re) => re.test(combinedText))) {
    return {
      tier: 'T4',
      allowed: false,
      requiresApproval: true,
      blockedReason: 'Blocked T4 action: destructive or credential-sensitive operations are prohibited.',
    };
  }

  if (action.targetUrl) {
    if (networkScope === 'offline') {
      return {
        tier: 'T3',
        allowed: false,
        requiresApproval: true,
        blockedReason: 'Blocked while network scope is offline. Switch to allowlist scope for approved docs hosts.',
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(action.targetUrl);
    } catch {
      return {
        tier: 'T4',
        allowed: false,
        requiresApproval: true,
        blockedReason: 'Invalid target URL format.',
      };
    }

    if (parsed.protocol !== 'https:') {
      return {
        tier: 'T3',
        allowed: false,
        requiresApproval: true,
        blockedReason: `Disallowed URL scheme "${parsed.protocol}" — only https:// is permitted.`,
      };
    }

    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_HOST_PATTERNS.some((re) => re.test(host))) {
      return {
        tier: 'T4',
        allowed: false,
        requiresApproval: true,
        blockedReason: `Host "${host}" is blocked (loopback, private network, or metadata endpoint).`,
      };
    }

    const normalizedAllowlist = allowlistedHosts.map((h) => h.toLowerCase().trim());
    const hostAllowed = normalizedAllowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    if (!hostAllowed) {
      return {
        tier: 'T3',
        allowed: false,
        requiresApproval: true,
        blockedReason: `Host "${host}" is outside the workspace allowlist.`,
      };
    }
  }

  switch (action.actionType) {
    case 'inspect':
    case 'screenshot':
    case 'wait':
      return { tier: 'T0', allowed: true, requiresApproval: false, blockedReason: null };
    case 'navigate':
      return { tier: 'T1', allowed: true, requiresApproval: false, blockedReason: null };
    case 'click':
    case 'fill':
      return { tier: 'T2', allowed: true, requiresApproval: true, blockedReason: null };
    case 'submit':
      return { tier: 'T3', allowed: true, requiresApproval: true, blockedReason: null };
    default:
      return {
        tier: 'T4',
        allowed: false,
        requiresApproval: true,
        blockedReason: 'Unknown LAM action type rejected by default-deny policy.',
      };
  }
}

export interface DagValidationResult {
  valid: boolean;
  waves: string[][];
  cycleNodes: string[];
  missingDeps: string[];
}

/**
 * Validates acyclicity and groups DAG nodes into deterministic topological execution waves (Kahn's algorithm).
 */
export function computeDagWaves(nodes: DagTaskNode[]): DagValidationResult {
  const idSet = new Set(nodes.map((n) => n.id));
  const missingDeps: string[] = [];
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const node of nodes) {
    const uniqueDeps = Array.from(new Set(node.dependsOn));
    for (const dep of uniqueDeps) {
      if (!idSet.has(dep)) {
        missingDeps.push(`${node.id}->${dep}`);
        continue;
      }
      adjacency.get(dep)!.push(node.id);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }

  const waves: string[][] = [];
  let ready = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  let visited = 0;

  while (ready.length > 0) {
    waves.push(ready);
    visited += ready.length;
    const nextReady: string[] = [];
    for (const id of ready) {
      for (const target of adjacency.get(id) ?? []) {
        const nextDeg = (inDegree.get(target) ?? 0) - 1;
        inDegree.set(target, nextDeg);
        if (nextDeg === 0) {
          nextReady.push(target);
        }
      }
    }
    ready = nextReady;
  }

  const cycleNodes = nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) > 0)
    .map((n) => n.id);

  return {
    valid: cycleNodes.length === 0 && missingDeps.length === 0 && visited === nodes.length,
    waves,
    cycleNodes,
    missingDeps,
  };
}

/**
 * Re-applies Zero-Trust LAM policies to every node inside a mission.
 */
export function applyPoliciesToMission(mission: SuperAgentMission): SuperAgentMission {
  const nodes = mission.nodes.map((node) => {
    if (!node.lamAction) {
      const requiresHitl = node.policyTier === 'T2' || node.policyTier === 'T3' || node.policyTier === 'T4';
      const nextStatus: DagNodeStatus =
        node.status === 'completed' || node.status === 'killed'
          ? node.status
          : node.policyTier === 'T4'
          ? 'blocked'
          : requiresHitl && node.status === 'pending'
          ? 'awaiting_approval'
          : node.status;
      return { ...node, status: nextStatus };
    }

    const lamPolicy = evaluateLamActionPolicy(node.lamAction, mission.networkScope, mission.allowlistedHosts);
    let status: DagNodeStatus = node.status;
    if (status !== 'completed' && status !== 'killed') {
      if (!lamPolicy.allowed) {
        status = 'blocked';
      } else if (lamPolicy.requiresApproval && status === 'pending') {
        status = 'awaiting_approval';
      } else if (lamPolicy.allowed && !lamPolicy.requiresApproval && status === 'blocked') {
        status = 'pending';
      }
    }
    return {
      ...node,
      policyTier: lamPolicy.tier,
      lamPolicy,
      status,
    };
  });

  return { ...mission, nodes };
}

/**
 * Deterministically advances the next executable topological wave of pending nodes
 * whose upstream dependencies have all completed.
 */
export function stepMissionWave(mission: SuperAgentMission): SuperAgentMission {
  const nodeMap = new Map(mission.nodes.map((n) => [n.id, n]));
  const toComplete = new Set<string>();

  for (const node of mission.nodes) {
    if (node.status !== 'pending') continue;
    const depsDone = node.dependsOn.every((depId) => nodeMap.get(depId)?.status === 'completed');
    if (depsDone) {
      toComplete.add(node.id);
    }
  }

  if (toComplete.size === 0) return mission;

  const updatedNodes = mission.nodes.map((node) => {
    if (!toComplete.has(node.id)) return node;
    return {
      ...node,
      status: 'completed' as const,
      outputSummary:
        node.outputSummary ||
        `Completed dry-run step for role "${node.role}" (${node.policyTier}).`,
    };
  });

  return { ...mission, nodes: updatedNodes };
}

/**
 * Immediately halts all non-completed nodes using the Zero-Trust Kill Switch.
 */
export function killMission(mission: SuperAgentMission): SuperAgentMission {
  return {
    ...mission,
    nodes: mission.nodes.map((node) =>
      node.status === 'completed' || node.status === 'blocked'
        ? node
        : { ...node, status: 'killed' as const }
    ),
  };
}

export function approveDagNode(mission: SuperAgentMission, nodeId: string): SuperAgentMission {
  return {
    ...mission,
    nodes: mission.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      if (node.lamPolicy && !node.lamPolicy.allowed) return node;
      if (node.status !== 'awaiting_approval') return node;
      return { ...node, status: 'pending' as const };
    }),
  };
}

export function blockDagNode(mission: SuperAgentMission, nodeId: string): SuperAgentMission {
  return {
    ...mission,
    nodes: mission.nodes.map((node) =>
      node.id === nodeId && node.status !== 'completed'
        ? { ...node, status: 'blocked' as const, outputSummary: 'Manually blocked by operator.' }
        : node
    ),
  };
}

export function summarizeEvidence(evidence: EvidenceRecord[]) {
  return evidence.reduce(
    (acc, item) => {
      acc[item.status] += 1;
      return acc;
    },
    { supported: 0, unverified: 0, contradicted: 0 }
  );
}

export function buildSampleSuperAgentMission(objective?: string): SuperAgentMission {
  const goal =
    objective?.trim() ||
    'Harden hybrid VPS + Tailscale GPU stack, inspect official docs via policy-gated LAM, and pass defensive release gates.';

  const base: SuperAgentMission = {
    missionId: 'mission-frontier-01',
    objective: goal,
    networkScope: 'allowlist',
    allowlistedHosts: DEFAULT_LAM_ALLOWLIST,
    createdAt: '2026-12-21T00:00:00.000Z',
    nodes: [
      {
        id: 'n-plan',
        role: 'planner',
        title: 'Decompose Mission DAG',
        description: 'Break objective into parallelizable open-weight worker stages and risk tiers.',
        modelAlias: 'gemini-helium / qwen3-8b',
        dependsOn: [],
        policyTier: 'T0',
        status: 'pending',
        outputSummary: 'Produced 6-node acyclic graph across 4 execution waves with defensive gates.',
      },
      {
        id: 'n-rag',
        role: 'researcher',
        title: 'Ground via LightRAG + Qdrant',
        description: 'Fetch architecture constraints from local GraphRAG corpus without paid API calls.',
        modelAlias: 'bge-m3 + lightrag',
        dependsOn: ['n-plan'],
        policyTier: 'T0',
        status: 'pending',
        outputSummary: 'Matched circuit breaker failover and non-root container constraints.',
      },
      {
        id: 'n-lam-docs',
        role: 'lam_operator',
        title: 'Inspect Allowlisted Docs',
        description: 'Open Tailscale Zero-Trust ACL docs to cross-verify egress policy syntax.',
        modelAlias: 'browser-use (dry-run)',
        dependsOn: ['n-plan'],
        policyTier: 'T1',
        status: 'pending',
        outputSummary: 'Read-only navigation plan verified against https://docs.tailscale.com.',
        lamAction: {
          actionType: 'navigate',
          targetUrl: 'https://docs.tailscale.com/kb/1018/acls',
          description: 'Read official ACL reference page (read-only).',
        },
      },
      {
        id: 'n-arch',
        role: 'architect',
        title: 'Synthesize Hardened Blueprint',
        description: 'Merge GraphRAG constraints with hardware tier quantizations and fallback topology.',
        modelAlias: 'gemini-helium / qwen3-32b',
        dependsOn: ['n-rag', 'n-lam-docs'],
        policyTier: 'T0',
        status: 'pending',
        outputSummary: 'Drafted Docker Compose override with cap_drop ALL and read-only rootfs.',
      },
      {
        id: 'n-adv',
        role: 'adversary',
        title: 'Defensive SAST & Policy Audit',
        description: 'Scan generated snippets using Semgrep, Bandit, and Trivy config rules.',
        modelAlias: 'sast-rule-engine',
        dependsOn: ['n-arch'],
        policyTier: 'T0',
        status: 'pending',
        outputSummary: 'Zero critical findings; root user and unpinned tag checks verified.',
      },
      {
        id: 'n-lam-submit',
        role: 'lam_operator',
        title: 'Apply PR Checklist Update',
        description: 'Click submit on the release hardening checklist inside GitHub workspace.',
        modelAlias: 'ui-tars (gated)',
        dependsOn: ['n-adv'],
        policyTier: 'T2',
        status: 'pending',
        outputSummary: 'Pauses for explicit operator approval before any state-changing UI action.',
        lamAction: {
          actionType: 'click',
          targetUrl: 'https://github.com/org/frontier-super-studio',
          selector: 'button[data-action="approve-checklist"]',
          description: 'Mark defensive release checklist item complete.',
        },
      },
      {
        id: 'n-lam-ssrf-test',
        role: 'lam_operator',
        title: 'Blocked Metadata Fetch Guard',
        description: 'Policy test ensuring internal cloud metadata endpoints are rejected automatically.',
        modelAlias: 'policy-sentinel',
        dependsOn: ['n-plan'],
        policyTier: 'T4',
        status: 'pending',
        outputSummary: '',
        lamAction: {
          actionType: 'navigate',
          targetUrl: 'http://169.254.169.254/latest/meta-data/',
          description: 'Verify SSRF metadata guard rejects non-https internal address.',
        },
      },
      {
        id: 'n-verify',
        role: 'verifier',
        title: 'Final Release Verification',
        description: 'Confirm unit tests, SHA-256 manifest, and evidence ledger before shipping.',
        modelAlias: 'qa-gatekeeper',
        dependsOn: ['n-lam-submit'],
        policyTier: 'T0',
        status: 'pending',
        outputSummary: 'All required waves green; exportable signed-style audit JSON ready.',
      },
    ],
    evidence: [
      {
        id: 'ev-1',
        nodeId: 'n-rag',
        claim: 'Circuit breaker trips after 3 consecutive GPU worker failures and falls back to local CPU.',
        status: 'supported',
        source: 'src/lib/circuitBreaker.ts',
      },
      {
        id: 'ev-2',
        nodeId: 'n-adv',
        claim: 'Non-root USER and pinned image tags enforced in deterministic SAST scanner.',
        status: 'supported',
        source: 'src/lib/sastScanner.ts',
      },
      {
        id: 'ev-3',
        nodeId: 'n-lam-ssrf-test',
        claim: 'Metadata IP 169.254.169.254 is blocked automatically by Zero-Trust LAM policy.',
        status: 'supported',
        source: 'src/lib/superAgentDag.ts',
      },
      {
        id: 'ev-4',
        nodeId: 'n-lam-submit',
        claim: 'External UI state mutations wait for human approval prior to execution.',
        status: 'unverified',
        source: 'Operator gate pending',
      },
    ],
  };

  return applyPoliciesToMission(base);
}
