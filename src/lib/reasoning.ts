export interface CriticScore {
  correctness: number;
  coherence: number;
  completeness: number;
  constraintAdherence: number;
  compositeScore: number;
  critique: string;
  shouldPrune: boolean;
}

export interface ReasoningNode {
  id: string;
  parentId: string | null;
  depth: number;
  branchIndex: number;
  label: string;
  thoughtText: string;
  score: CriticScore;
  pruned: boolean;
}

export interface TotResult {
  problem: string;
  winningNodeId: string;
  finalAnswer: string;
  confidence: number;
  totalNodes: number;
  prunedNodes: number;
  nodes: ReasoningNode[];
  source: 'gemini' | 'sample';
}

export interface PodcastTurn {
  turnIndex: number;
  speakerId: 'host_a' | 'host_b';
  speakerName: string;
  text: string;
  pauseAfterMs: number;
}

export interface PodcastScript {
  title: string;
  topic: string;
  turns: PodcastTurn[];
  estimatedSeconds: number;
  source: 'gemini' | 'sample';
}

export function computeCompositeScore(
  correctness: number,
  coherence: number,
  completeness: number,
  constraintAdherence: number
): number {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const weighted =
    clamp(correctness) * 0.35 +
    clamp(coherence) * 0.2 +
    clamp(completeness) * 0.25 +
    clamp(constraintAdherence) * 0.2;
  return Number(weighted.toFixed(2));
}

export function evaluateAndPruneTree(
  rawNodes: Array<Omit<ReasoningNode, 'pruned' | 'score'> & { score: Omit<CriticScore, 'compositeScore' | 'shouldPrune'> }>,
  pruneThreshold: number
): { nodes: ReasoningNode[]; winningNodeId: string; prunedNodes: number } {
  const evaluated: ReasoningNode[] = rawNodes.map((n) => {
    const compositeScore = computeCompositeScore(
      n.score.correctness,
      n.score.coherence,
      n.score.completeness,
      n.score.constraintAdherence
    );
    const shouldPrune = compositeScore < pruneThreshold;
    return {
      ...n,
      pruned: shouldPrune,
      score: {
        ...n.score,
        compositeScore,
        shouldPrune,
      },
    };
  });

  const survivors = evaluated.filter((n) => !n.pruned);
  const pool = survivors.length > 0 ? survivors : evaluated;
  const winner = [...pool].sort((a, b) => {
    if (b.score.compositeScore !== a.score.compositeScore) {
      return b.score.compositeScore - a.score.compositeScore;
    }
    return b.depth - a.depth;
  })[0];

  return {
    nodes: evaluated,
    winningNodeId: winner?.id ?? '',
    prunedNodes: evaluated.filter((n) => n.pruned).length,
  };
}

export function estimatePodcastDurationSeconds(turns: PodcastTurn[]): number {
  const words = turns.reduce((acc, t) => acc + t.text.trim().split(/\s+/).filter(Boolean).length, 0);
  const pauseSec = turns.reduce((acc, t) => acc + t.pauseAfterMs, 0) / 1000;
  // ~145 words per minute natural conversational pace
  return Math.max(10, Math.round((words / 145) * 60 + pauseSec));
}

export function buildSampleTotResult(problem: string, pruneThreshold: number): TotResult {
  const rawNodes = [
    {
      id: 'n-0',
      parentId: null,
      depth: 0,
      branchIndex: 0,
      label: 'Root framing',
      thoughtText: `Decompose "${problem.slice(0, 120)}" into failure domains, hardware bounds, security boundaries, and rollback path.`,
      score: {
        correctness: 0.9,
        coherence: 0.92,
        completeness: 0.85,
        constraintAdherence: 0.95,
        critique: 'Clear framing with explicit defensive and zero-key constraints.',
      },
    },
    {
      id: 'n-1a',
      parentId: 'n-0',
      depth: 1,
      branchIndex: 0,
      label: 'Branch A · Single VPS monolith',
      thoughtText: 'Run LLM, Qdrant, LightRAG, and ComfyUI inside one shared bridge network on a single CPU VPS without limits.',
      score: {
        correctness: 0.42,
        coherence: 0.6,
        completeness: 0.35,
        constraintAdherence: 0.25,
        critique: 'Violates zero-trust network isolation and risks OOM killing the gateway during video jobs.',
      },
    },
    {
      id: 'n-1b',
      parentId: 'n-0',
      depth: 1,
      branchIndex: 1,
      label: 'Branch B · Hybrid split + circuit breakers',
      thoughtText: 'Pin control plane (Caddy, Gateway, Qdrant, LightRAG, Letta) on CPU VPS; offload heavy inference/media to Tailscale GPU worker guarded by async circuit breakers.',
      score: {
        correctness: 0.91,
        coherence: 0.89,
        completeness: 0.86,
        constraintAdherence: 0.94,
        critique: 'Preserves chat availability when the GPU sleeps and enforces one-way Tailscale ACLs.',
      },
    },
    {
      id: 'n-1c',
      parentId: 'n-0',
      depth: 1,
      branchIndex: 2,
      label: 'Branch C · Cloud-only paid APIs',
      thoughtText: 'Route all reasoning and media through closed commercial endpoints to avoid self-hosting overhead.',
      score: {
        correctness: 0.72,
        coherence: 0.8,
        completeness: 0.55,
        constraintAdherence: 0.1,
        critique: 'Breaks the mandatory self-hosted zero-paid-API architecture requirement.',
      },
    },
    {
      id: 'n-2b',
      parentId: 'n-1b',
      depth: 2,
      branchIndex: 0,
      label: 'Best-of-N Refinement · Durable SQLite WAL Queue',
      thoughtText: 'Pair circuit breaker OPEN transitions with a durable SQLite WAL job queue for image/video tasks and local CPU Qwen3 fallback for chat. Run targeted backup_daemon snapshots before destructive approvals.',
      score: {
        correctness: 0.95,
        coherence: 0.93,
        completeness: 0.92,
        constraintAdherence: 0.96,
        critique: 'Optimal balance of fault tolerance, zero-trust containment, and graceful degradation.',
      },
    },
  ];

  const { nodes, winningNodeId, prunedNodes } = evaluateAndPruneTree(rawNodes, pruneThreshold);
  const winner = nodes.find((n) => n.id === winningNodeId);

  return {
    problem,
    winningNodeId,
    finalAnswer:
      'Deploy the always-on control plane on the low-cost CPU VPS across isolated Docker bridge networks, connect the optional GPU worker over one-way Tailscale ACLs with mutual bearer auth, guard every remote call with an async CLOSED/OPEN/HALF_OPEN circuit breaker backed by a SQLite WAL queue, and require pre-action backup snapshots before human-approved destructive operations.',
    confidence: winner?.score.compositeScore ?? 0.94,
    totalNodes: nodes.length,
    prunedNodes,
    nodes,
    source: 'sample',
  };
}

export function buildSamplePodcastScript(topic: string): PodcastScript {
  const turns: PodcastTurn[] = [
    {
      turnIndex: 0,
      speakerId: 'host_a',
      speakerName: 'Alex',
      text: `Welcome back to the Super-Studio briefing. Today we are unpacking ${topic}, and specifically how a self-hosted stack handles failures without dropping your chat session.`,
      pauseAfterMs: 300,
    },
    {
      turnIndex: 1,
      speakerId: 'host_b',
      speakerName: 'Maya',
      text: 'The key shift is stopping the single-box assumption. You keep your control plane—Caddy, Gateway, Qdrant, and memory—on a lean always-on CPU VPS, and treat any GPU worker over Tailscale as an opportunistic accelerator.',
      pauseAfterMs: 350,
    },
    {
      turnIndex: 2,
      speakerId: 'host_a',
      speakerName: 'Alex',
      text: 'So when the GPU box goes to sleep mid-afternoon, the circuit breaker trips cleanly instead of hanging every request?',
      pauseAfterMs: 250,
    },
    {
      turnIndex: 3,
      speakerId: 'host_b',
      speakerName: 'Maya',
      text: 'Exactly. Three consecutive heartbeat failures open the breaker. Text chat quietly degrades to your local Qwen3 quantized model on CPU, while heavy video and image jobs park inside a durable SQLite WAL queue until the worker reconnects.',
      pauseAfterMs: 300,
    },
    {
      turnIndex: 4,
      speakerId: 'host_a',
      speakerName: 'Alex',
      text: 'And for security isolation, every live HTML or React Canvas artifact renders inside an opaque-origin iframe without allow-same-origin, so untrusted preview code can never read session tokens or local storage.',
      pauseAfterMs: 300,
    },
  ];
  return {
    title: `Audio Overview: ${topic.slice(0, 64)}`,
    topic,
    turns,
    estimatedSeconds: estimatePodcastDurationSeconds(turns),
    source: 'sample',
  };
}
