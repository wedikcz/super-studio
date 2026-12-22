import { useState, useRef, useEffect } from 'react';
import { Send, Square, Brain, ChevronDown, ChevronRight, Code2, AlertCircle, Layers, Wrench } from 'lucide-react';
import type { ArtifactDoc, ChatTurn, IntentClassification, MemoryBlock } from '../lib/contracts';
import { classifyIntent } from '../lib/intentRouter';
import { sha256Hex } from '../lib/diffPatcher';
import { ReasoningLabPanel } from './ReasoningLabPanel';
import { PodcastStudioPanel } from './PodcastStudioPanel';
import { GraphRagPanel } from './GraphRagPanel';
import { VoiceLivePanel } from './VoiceLivePanel';
import { MultiAgentPanel } from './MultiAgentPanel';

interface ChatViewProps {
  messages: ChatTurn[];
  setMessages: React.Dispatch<React.SetStateAction<ChatTurn[]>>;
  memoryBlocks: MemoryBlock[];
  onCreateArtifact: (doc: ArtifactDoc) => void;
  onOpenCanvasWorkspace?: () => void;
  activeTierLabel: string;
  clientLayoutMode: string;
  savedSessions?: Array<{
    id: string;
    workspaceId: string;
    title: string;
    updatedAt: string;
    turns: ChatTurn[];
  }>;
  activeSessionId?: string;
  onRestoreSession?: (session: {
    id: string;
    workspaceId: string;
    title: string;
    updatedAt: string;
    turns: ChatTurn[];
  }) => void;
  onDeleteSession?: (id: string) => void;
}

const STARTER_PROMPTS = [
  'Architect a zero-trust hybrid split deployment between a 16 GB CPU VPS and a 24 GB Tailscale GPU worker, explaining circuit breaker fallbacks.',
  'Run a defensive audit checklist for Dockerfiles and FastAPI gateways using Semgrep, Bandit, Trivy, and pip-audit.',
  'Build a standalone HTML dashboard artifact visualizing the LightRAG + Qdrant BGE-M3 retrieval pipeline.',
  'Draft a concise two-host NotebookLM podcast script summarizing how opaque-origin iframes protect live Canvas previews.',
];

function extractCodeBlock(text: string): { lang: string; code: string } | null {
  const match = text.match(/```(html|svg|markdown|python|yaml|json)\s*\n([\s\S]*?)```/i);
  if (!match) return null;
  return { lang: match[1].toLowerCase(), code: match[2].trim() };
}

export function ChatView({
  messages,
  setMessages,
  memoryBlocks,
  onCreateArtifact,
  onOpenCanvasWorkspace,
  activeTierLabel,
  clientLayoutMode,
  savedSessions = [],
  activeSessionId,
  onRestoreSession,
  onDeleteSession,
}: ChatViewProps) {
  const [studioMode, setStudioMode] = useState<'chat' | 'tot' | 'podcast' | 'graphrag' | 'voice' | 'agents'>('chat');
  const [pendingMissionObjective, setPendingMissionObjective] = useState<string | undefined>(undefined);
  const [input, setInput] = useState('');
  const [highThinking, setHighThinking] = useState(true);
  const [useTools, setUseTools] = useState(false);
  const [loading, setLoading] = useState(false);
  const [toolTraces, setToolTraces] = useState<Record<string, Array<{ toolName: string; ok: boolean; summary: string; durationMs: number }>>>({});
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [liveIntentPreview, setLiveIntentPreview] = useState<IntentClassification>(() =>
    classifyIntent('', true)
  );
  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setLiveIntentPreview(classifyIntent(input, highThinking));
  }, [input, highThinking]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, loading]);

  const toggleThought = (id: string) => {
    setExpandedThoughts((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  };

  const finalizeAssistantArtifact = async (assistantId: string, replyText: string, intent: IntentClassification) => {
    const extracted = extractCodeBlock(replyText);
    if (!extracted || (extracted.lang !== 'html' && extracted.lang !== 'svg' && extracted.lang !== 'markdown')) {
      return;
    }
    const linkedArtifactId = `art-${Date.now()}`;
    const hash = await sha256Hex(extracted.code);
    onCreateArtifact({
      id: linkedArtifactId,
      title: `Generated ${extracted.lang.toUpperCase()} Artifact`,
      kind: extracted.lang === 'markdown' ? 'markdown' : 'html',
      content: extracted.code,
      currentRevision: 1,
      updatedAt: new Date().toISOString(),
      revisions: [
        {
          revision: 1,
          content: extracted.code,
          sha256: hash,
          summary: `Extracted from chat intent ${intent.primaryIntent}`,
          appliedHunksCount: 0,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    setMessages((prev) =>
      prev.map((m) => (m.id === assistantId ? { ...m, linkedArtifactId } : m))
    );
  };

  const handleSubmit = async (overridePrompt?: string) => {
    const prompt = (overridePrompt ?? input).trim();
    if (!prompt || loading) return;

    const intent = classifyIntent(prompt, highThinking);
    const userTurn: ChatTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: prompt,
      intent,
      createdAt: new Date().toISOString(),
    };

    const assistantId = `a-${Date.now() + 1}`;
    setMessages((prev) => [...prev, userTurn]);
    setInput('');
    setLoading(true);

    const memoryContext = memoryBlocks
      .filter((b) => b.tier !== 'archival_episodic')
      .map((b) => `[${b.label}] ${b.content}`)
      .join('\n');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (useTools) {
        const resp = await fetch('/api/agent/tools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt }),
          signal: controller.signal,
        });
        const data = (await resp.json()) as {
          text?: string;
          model?: string;
          toolTrace?: Array<{ toolName: string; ok: boolean; summary: string; durationMs: number }>;
          error?: { message?: string } | string;
        };
        if (!resp.ok || data.error) {
          const errMsg = typeof data.error === 'string' ? data.error : data.error?.message;
          setMessages((prev) => [
            ...prev,
            {
              id: assistantId,
              role: 'assistant',
              content: '',
              intent,
              error: errMsg || `Request failed (${resp.status}).`,
              createdAt: new Date().toISOString(),
            },
          ]);
        } else {
          const replyText = data.text ?? '';
          if (Array.isArray(data.toolTrace) && data.toolTrace.length > 0) {
            setToolTraces((prev) => ({ ...prev, [assistantId]: data.toolTrace! }));
          }
          setMessages((prev) => [
            ...prev,
            {
              id: assistantId,
              role: 'assistant',
              content: replyText,
              thinkingLevel: 'low',
              modelUsed: data.model ?? 'gemini-helium',
              intent,
              createdAt: new Date().toISOString(),
            },
          ]);
          await finalizeAssistantArtifact(assistantId, replyText, intent);
        }
        return;
      }

      // Real SSE token-by-token streaming via /api/chat/stream
      const resp = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          highThinking,
          intentHint: intent.primaryIntent,
          memoryContext,
        }),
        signal: controller.signal,
      });

      if (!resp.ok || !resp.body) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: { message?: string } | string };
        const errMsg = typeof errData.error === 'string' ? errData.error : errData.error?.message;
        setMessages((prev) => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            content: '',
            intent,
            error: errMsg || `Stream request failed (${resp.status}).`,
            createdAt: new Date().toISOString(),
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          content: '',
          thinkingLevel: highThinking ? 'high' : 'low',
          modelUsed: 'gemini-helium',
          intent,
          createdAt: new Date().toISOString(),
        },
      ]);

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accText = '';
      let accThought = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const eventMatch = frame.match(/^event:\s*(.+)$/m);
          const dataMatch = frame.match(/^data:\s*(.+)$/m);
          if (!eventMatch || !dataMatch) continue;
          const eventName = eventMatch[1].trim();
          const payload = JSON.parse(dataMatch[1]) as { text?: string; error?: string };

          if (eventName === 'delta' && payload.text) {
            accText += payload.text;
            const snapshot = accText;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: snapshot } : m))
            );
          } else if (eventName === 'thought' && payload.text) {
            accThought += payload.text;
            const thoughtSnap = accThought;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, thoughtSummary: thoughtSnap } : m))
            );
          } else if (eventName === 'error' && payload.error) {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, error: payload.error } : m))
            );
          }
        }
      }

      if (accText) {
        await finalizeAssistantArtifact(assistantId, accText, intent);
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: '',
          intent,
          error: err instanceof Error ? err.message : 'Network error calling streaming endpoint.',
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
            Unified Executive Chat
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#94A3B8]">
            Semantic intent routing across GraphRAG, Canvas artifacts, defensive SAST audits, and hardware-aware fallback policies.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#94A3B8] tabular-nums md:whitespace-nowrap">
          <span>{activeTierLabel.replace(' · ', ' ')}</span>
          <span aria-hidden="true">·</span>
          <span>{clientLayoutMode}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">gemini-helium</span>
        </div>
      </div>

      {/* Studio Sub-Mode Switcher */}
      <div className="flex flex-wrap items-center gap-1 self-start rounded-md bg-[#121721] p-1" role="tablist" aria-label="Cognitive Studio Mode">
        {(
          [
            { id: 'chat', label: 'Executive Chat' },
            { id: 'tot', label: 'Reasoning (ToT)' },
            { id: 'podcast', label: 'Audio Overview' },
            { id: 'graphrag', label: 'GraphRAG' },
            { id: 'voice', label: 'Voice Live' },
            { id: 'agents', label: 'Agents DAG' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={studioMode === tab.id}
            onClick={() => setStudioMode(tab.id)}
            className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
              studioMode === tab.id ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {studioMode === 'tot' && <ReasoningLabPanel />}
      {studioMode === 'podcast' && <PodcastStudioPanel />}
      {studioMode === 'graphrag' && (
        <GraphRagPanel
          onDispatchToAgentsDag={(objective) => {
            setPendingMissionObjective(objective);
            setStudioMode('agents');
          }}
          onOpenCanvasWorkspace={onOpenCanvasWorkspace}
        />
      )}
      {studioMode === 'voice' && <VoiceLivePanel />}
      {studioMode === 'agents' && <MultiAgentPanel initialObjective={pendingMissionObjective} />}

      {studioMode === 'chat' && (
        <>
      {savedSessions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[rgba(148,163,184,0.14)] bg-[#121721] px-3 py-2 text-xs">
          <span className="font-mono text-[11px] text-[#64748B]">
            Persisted sessions ({savedSessions.length})
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {savedSessions.slice(0, 4).map((sess) => {
              const active = sess.id === activeSessionId;
              return (
                <div key={sess.id} className="inline-flex items-center rounded border border-[rgba(148,163,184,0.18)] bg-[#0B0E14]">
                  <button
                    type="button"
                    onClick={() => onRestoreSession?.(sess)}
                    className={`max-w-[180px] truncate px-2.5 py-1 text-left text-[11px] ${
                      active ? 'font-semibold text-[#7DD3FC]' : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                    }`}
                  >
                    {sess.title}
                  </button>
                  {onDeleteSession && (
                    <button
                      type="button"
                      aria-label={`Delete session ${sess.title}`}
                      onClick={() => onDeleteSession(sess.id)}
                      className="border-l border-[rgba(148,163,184,0.14)] px-1.5 py-1 text-[10px] text-[#64748B] hover:text-[#FCA5A5]"
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Live Intent Classification Preview Row */}
      <div className="grid grid-cols-1 gap-4 border-b border-[rgba(148,163,184,0.14)] pb-4 text-xs sm:grid-cols-4">
        <div>
          <div className="text-[#64748B]">Predicted intent</div>
          <div className="mt-1 font-mono text-[#E2E8F0]">{liveIntentPreview.primaryIntent}</div>
        </div>
        <div>
          <div className="text-[#64748B]">Target worker</div>
          <div className="mt-1 font-mono text-[#E2E8F0]">{liveIntentPreview.primaryWorker}</div>
        </div>
        <div>
          <div className="text-[#64748B]">Complexity · confidence</div>
          <div className="mt-1 font-mono text-[#E2E8F0] tabular-nums">
            {liveIntentPreview.complexityScore.toFixed(2)} · {Math.round(liveIntentPreview.confidence * 100)}%
          </div>
        </div>
        <div>
          <div className="text-[#64748B]">Fallback policy</div>
          <div className="mt-1 text-[#CBD5E1]">{liveIntentPreview.fallbackBehavior}</div>
        </div>
      </div>

      {/* Conversation Feed */}
      <div className="flex min-h-[340px] flex-col gap-5" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-2">
            {STARTER_PROMPTS.map((starter, idx) => (
              <button
                key={starter}
                type="button"
                onClick={() => handleSubmit(starter)}
                className="group flex flex-col items-start rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 text-left transition-colors hover:border-[#38BDF8]/50 hover:bg-[#181F2C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
              >
                <span className="text-xs font-medium text-[#38BDF8] tabular-nums">0{idx + 1}. Starter workflow</span>
                <span className="mt-1.5 text-sm leading-relaxed text-[#CBD5E1] group-hover:text-[#F8FAFC]">
                  {starter}
                </span>
              </button>
            ))}
          </div>
        ) : (
          messages.map((turn) => (
            <article
              key={turn.id}
              className={`rounded-lg border p-4 sm:p-5 ${
                turn.role === 'user'
                  ? 'border-[rgba(56,189,248,0.28)] bg-[#121721]'
                  : 'border-[rgba(148,163,184,0.14)] bg-[#0F141D]'
              }`}
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#F8FAFC]">
                    {turn.role === 'user' ? 'Operator' : 'Executive Architect'}
                  </span>
                  {turn.intent && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[#7DD3FC]">{turn.intent.primaryIntent}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{turn.intent.primaryWorker}</span>
                    </>
                  )}
                  {turn.thinkingLevel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Thinking: {turn.thinkingLevel}</span>
                    </>
                  )}
                </div>
                <span className="font-mono tabular-nums text-[#64748B]">
                  {new Date(turn.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              {turn.thoughtSummary && (
                <div className="mb-3 rounded-md border border-[rgba(148,163,184,0.14)] bg-[#121721]">
                  <button
                    type="button"
                    onClick={() => toggleThought(turn.id)}
                    aria-expanded={Boolean(expandedThoughts[turn.id])}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC]"
                  >
                    {expandedThoughts[turn.id] ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <Brain className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                    <span>Reasoning trace ({turn.thinkingLevel === 'high' ? 'High depth' : 'Fast'})</span>
                  </button>
                  {expandedThoughts[turn.id] && (
                    <pre className="whitespace-pre-wrap border-t border-[rgba(148,163,184,0.14)] px-3 py-2.5 font-mono text-xs leading-relaxed text-[#94A3B8]">
                      {turn.thoughtSummary}
                    </pre>
                  )}
                </div>
              )}

              {turn.error ? (
                <div className="flex items-start gap-2.5 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-3 text-sm text-[#FCA5A5]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <div className="font-medium text-[#FECACA]">Execution error</div>
                    <p className="mt-0.5 text-xs leading-relaxed">{turn.error}</p>
                  </div>
                </div>
              ) : (
                <div className="whitespace-pre-wrap text-sm leading-relaxed text-[#E2E8F0]">
                  {turn.content}
                </div>
              )}

              {toolTraces[turn.id] && toolTraces[turn.id].length > 0 && (
                <div className="mt-3 flex flex-col gap-1.5 border-t border-[rgba(148,163,184,0.14)] pt-3">
                  <div className="text-[11px] font-medium text-[#7DD3FC]">Tool calls executed</div>
                  {toolTraces[turn.id].map((tr, idx) => (
                    <div
                      key={`${turn.id}-tool-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#121721] px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <span className={tr.ok ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'}>{tr.toolName}</span>
                      <span className="flex-1 text-[#CBD5E1]">{tr.summary}</span>
                      <span className="tabular-nums text-[#64748B]">{tr.durationMs} ms</span>
                    </div>
                  ))}
                </div>
              )}

              {turn.linkedArtifactId && (
                <div className="mt-3 flex items-center gap-2 border-t border-[rgba(148,163,184,0.14)] pt-3 text-xs text-[#7DD3FC]">
                  <Code2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Artifact extracted and added to the Live Canvas workspace.</span>
                </div>
              )}
            </article>
          ))
        )}

        {loading && (
          <div className="flex items-center gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#0F141D] p-4 text-sm text-[#94A3B8]">
            <Layers className="h-4 w-4 shrink-0 animate-pulse text-[#38BDF8]" />
            <span>
              Routing through {liveIntentPreview.primaryWorker} with {highThinking ? 'high thinking depth' : 'low latency mode'}…
            </span>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className="rounded-lg border border-[rgba(148,163,184,0.2)] bg-[#121721] p-3"
      >
        <label htmlFor="exec-chat-input" className="sr-only">
          Ask Frontier Super-Studio
        </label>
        <textarea
          id="exec-chat-input"
          rows={3}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="Ask for architecture design, GraphRAG retrieval plans, defensive SAST checklists, or Canvas HTML artifacts…"
          className="w-full resize-none bg-transparent text-sm leading-relaxed text-[#F8FAFC] placeholder-[#64748B] focus:outline-none"
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(148,163,184,0.14)] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-md bg-[#0B0E14] p-1" role="group" aria-label="Thinking depth">
              <button
                type="button"
                onClick={() => setHighThinking(false)}
                className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
                  !highThinking ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Fast Chat
              </button>
              <button
                type="button"
                onClick={() => setHighThinking(true)}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
                  highThinking ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <Brain className="h-3.5 w-3.5 shrink-0" />
                High Thinking
              </button>
            </div>
            <button
              type="button"
              aria-pressed={useTools}
              onClick={() => setUseTools((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium ${
                useTools
                  ? 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#7DD3FC]'
                  : 'border-[rgba(148,163,184,0.2)] bg-[#0B0E14] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              <Wrench className="h-3.5 w-3.5 shrink-0" />
              <span>Tool Agent</span>
            </button>
          </div>
          {loading ? (
            <button
              type="button"
              onClick={handleStopStream}
              className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-md border border-[#DC2626]/60 bg-[#DC2626]/15 px-4 py-2 text-xs font-semibold text-[#FCA5A5] hover:bg-[#DC2626]/25"
            >
              <Square className="h-3.5 w-3.5 shrink-0" />
              <span>Stop Stream</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5 shrink-0" />
              <span>{useTools ? 'Run Agent' : 'Stream Prompt'}</span>
            </button>
          )}
        </div>
      </form>
        </>
      )}
    </div>
  );
}
