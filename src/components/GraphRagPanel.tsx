import { useState, useMemo, useEffect } from 'react';
import {
  Search,
  Plus,
  AlertCircle,
  Trash2,
  Sparkles,
  ShieldAlert,
  Network,
  Download,
  ArrowRight,
  Cpu,
} from 'lucide-react';
import {
  SEED_GRAPHRAG_DOCS,
  queryGraphRag,
  type GraphRagDoc,
  type LightRagMode,
} from '../lib/graphRag';
import {
  SAMPLE_OSINT_BRIEF,
  mergeDynamicGraph,
  type ExpandedEdge,
  type ExpandedEntity,
  type OsintGraphExpansionResult,
} from '../lib/graphExpansion';
import { OSINT_WRAPPER_CATALOG, type OsintWrapperId } from '../lib/osintWrappers';
import type { DeepResearchDossier } from '../lib/deepResearchEngine';
import { sha256Hex } from '../lib/diffPatcher';
import type { ExtractedIndicator } from '../lib/defensiveKnowledge';

const GRAPHRAG_STORAGE_KEY = 'frontier_superstudio_graphrag_v1';
const EXPANSION_STORAGE_KEY = 'frontier_superstudio_graphrag_expansions_v1';

const TYPE_COLORS: Record<string, string> = {
  service: '#38BDF8',
  model: '#F59E0B',
  network: '#A78BFA',
  policy: '#4ADE80',
  cve: '#F87171',
  indicator: '#22D3EE',
  concept: '#94A3B8',
};

interface GraphRagPanelProps {
  onDispatchToAgentsDag?: (objective: string) => void;
  onOpenCanvasWorkspace?: () => void;
}

export function GraphRagPanel({ onDispatchToAgentsDag, onOpenCanvasWorkspace }: GraphRagPanelProps = {}) {
  const [docs, setDocs] = useState<GraphRagDoc[]>(() => {
    try {
      const raw = window.localStorage.getItem(GRAPHRAG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as GraphRagDoc[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return SEED_GRAPHRAG_DOCS;
  });

  const [query, setQuery] = useState('Tailscale circuit breaker fallback Qwen3');
  const [mode, setMode] = useState<LightRagMode>('mix');
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [synthesis, setSynthesis] = useState<string | null>(null);
  const [synthesizing, setSynthesizing] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  // Dynamic OSINT Expansion state
  const [extraEntities, setExtraEntities] = useState<ExpandedEntity[]>(() => {
    try {
      const raw = window.localStorage.getItem(EXPANSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { entities?: ExpandedEntity[]; edges?: ExpandedEdge[] };
        if (Array.isArray(parsed.entities)) return parsed.entities;
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [extraEdges, setExtraEdges] = useState<ExpandedEdge[]>(() => {
    try {
      const raw = window.localStorage.getItem(EXPANSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { entities?: ExpandedEntity[]; edges?: ExpandedEdge[] };
        if (Array.isArray(parsed.edges)) return parsed.edges;
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [osintTopic, setOsintTopic] = useState('Hybrid Gateway Hardening & CVE Triage');
  const [osintBrief, setOsintBrief] = useState('');
  const [sourceScope, setSourceScope] = useState<'offline_intel' | 'allowlisted_docs'>('offline_intel');
  const [liveOsvLookup, setLiveOsvLookup] = useState(false);
  const [osvLookups, setOsvLookups] = useState<Array<{ cve: string; status: string; summary: string }>>([]);
  const [expanding, setExpanding] = useState(false);
  const [runningDeepResearch, setRunningDeepResearch] = useState(false);
  const [selectedWrappers, setSelectedWrappers] = useState<OsintWrapperId[]>(() =>
    OSINT_WRAPPER_CATALOG.map((w) => w.id)
  );
  const [dossier, setDossier] = useState<DeepResearchDossier | null>(null);
  const [expansionSummary, setExpansionSummary] = useState<string | null>(null);
  const [lastIndicators, setLastIndicators] = useState<ExtractedIndicator[]>([]);

  useEffect(() => {
    let active = true;
    fetch('/api/graphrag/corpus')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            ok?: boolean;
            docs?: GraphRagDoc[];
            expandedEntities?: ExpandedEntity[];
            expandedEdges?: ExpandedEdge[];
          } | null
        ) => {
          if (!active || !data?.ok) return;
          if (Array.isArray(data.docs) && data.docs.length > 0) setDocs(data.docs);
          if (Array.isArray(data.expandedEntities) && data.expandedEntities.length > 0) {
            setExtraEntities(data.expandedEntities);
          }
          if (Array.isArray(data.expandedEdges) && data.expandedEdges.length > 0) {
            setExtraEdges(data.expandedEdges);
          }
        }
      )
      .catch(() => {
        // Offline / localStorage fallback remains active
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(GRAPHRAG_STORAGE_KEY, JSON.stringify(docs));
    } catch {
      // ignore
    }
  }, [docs]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EXPANSION_STORAGE_KEY,
        JSON.stringify({ entities: extraEntities, edges: extraEdges })
      );
    } catch {
      // ignore
    }
  }, [extraEntities, extraEdges]);

  const rawResult = useMemo(() => queryGraphRag(docs, query, mode, 5), [docs, query, mode]);
  const result = useMemo(() => {
    if (mode === 'naive') return rawResult;
    const merged = mergeDynamicGraph(rawResult.entities, rawResult.edges, extraEntities, extraEdges, 18);
    return { ...rawResult, entities: merged.entities, edges: merged.edges };
  }, [rawResult, mode, extraEntities, extraEdges]);

  // Compute radial SVG positions for extracted & expanded entities
  const nodePositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const count = result.entities.length;
    const cx = 240;
    const cy = 152;
    const rx = 180;
    const ry = 108;
    result.entities.forEach((entity, idx) => {
      const angle = (idx / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
      map.set(entity.id, {
        x: cx + rx * Math.cos(angle),
        y: cy + ry * Math.sin(angle),
      });
    });
    return map;
  }, [result.entities]);

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    const content = newContent.trim();
    if (!title || !content) {
      setFormError('Document title and content are both required.');
      return;
    }
    setFormError(null);
    try {
      const resp = await fetch('/api/graphrag/corpus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ingest', title, content }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        docs?: GraphRagDoc[];
        error?: { message?: string };
      };
      if (resp.ok && data.ok && Array.isArray(data.docs)) {
        setDocs(data.docs);
      } else if (!resp.ok) {
        setFormError(data.error?.message || 'Document ingestion blocked by policy.');
        return;
      }
    } catch {
      setDocs((prev) => [
        { id: `doc-${Date.now()}`, title, content, addedAt: new Date().toISOString() },
        ...prev,
      ]);
    }
    setNewTitle('');
    setNewContent('');
  };

  const handleDeleteDoc = async (id: string) => {
    setDocs((prev) => prev.filter((d) => d.id !== id));
    try {
      const resp = await fetch('/api/graphrag/corpus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      });
      const data = (await resp.json()) as { ok?: boolean; docs?: GraphRagDoc[] };
      if (resp.ok && data.ok && Array.isArray(data.docs)) setDocs(data.docs);
    } catch {
      // local removal already applied
    }
  };

  const handleSynthesize = async () => {
    if (!query.trim() || synthesizing) return;
    setSynthesizing(true);
    setApiError(null);
    const context = [
      ...result.chunks.map((c) => `[chunk ${c.id} · rerank=${c.rerankScore}] ${c.text}`),
      result.entities.length > 0
        ? `Graph Entities: ${result.entities.map((e) => `${e.label} (${e.type})`).join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const resp = await fetch('/api/graphrag/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, mode, context }),
      });
      const data = (await resp.json()) as { answer?: string; error?: string };
      if (!resp.ok || data.error) {
        setApiError(data.error || `Synthesis failed (${resp.status}).`);
        return;
      }
      setSynthesis(data.answer ?? '');
    } catch (err: unknown) {
      setApiError(err instanceof Error ? err.message : 'Network error calling /api/graphrag/synthesize.');
    } finally {
      setSynthesizing(false);
    }
  };

  const handleExpandGraph = async (skipAi: boolean) => {
    if ((!osintTopic.trim() && !osintBrief.trim()) || expanding) return;
    setExpanding(true);
    setApiError(null);
    setExpansionSummary(null);
    try {
      const resp = await fetch('/api/research/expand-graph', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: osintTopic.trim(),
          rawIntel: osintBrief.trim(),
          sourceScope,
          skipAi,
        }),
      });
      const data = (await resp.json()) as OsintGraphExpansionResult & {
        ok?: boolean;
        aiAugmented?: boolean;
        aiNotice?: string | null;
        error?: string;
      };
      if (!resp.ok || data.error || !data.sourceDoc) {
        setApiError(data.error || `OSINT graph expansion failed (${resp.status}).`);
        return;
      }
      setDocs((prev) => [data.sourceDoc, ...prev.filter((d) => d.id !== data.sourceDoc.id)]);
      setExtraEntities((prev) => [...data.newEntities, ...prev].slice(0, 64));
      setExtraEdges((prev) => [...data.newEdges, ...prev].slice(0, 96));
      setLastIndicators(data.indicators ?? []);
      setExpansionSummary(
        `${data.summary}${data.aiAugmented ? ' (Enriched via gemini-helium)' : data.aiNotice ? ` (${data.aiNotice})` : ''}`
      );
      if (mode === 'naive') setMode('mix');
    } catch (err: unknown) {
      setApiError(err instanceof Error ? err.message : 'Network error calling /api/research/expand-graph.');
    } finally {
      setExpanding(false);
    }
  };

  const handleClearExpansions = async () => {
    setExtraEntities([]);
    setExtraEdges([]);
    setLastIndicators([]);
    setOsvLookups([]);
    setDossier(null);
    setExpansionSummary(null);
    try {
      const resp = await fetch('/api/graphrag/corpus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset' }),
      });
      const data = (await resp.json()) as { ok?: boolean; docs?: GraphRagDoc[] };
      if (resp.ok && data.ok && Array.isArray(data.docs)) setDocs(data.docs);
    } catch {
      // local reset complete
    }
  };

  const toggleWrapper = (id: OsintWrapperId) => {
    setSelectedWrappers((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((item) => item !== id)
          : prev
        : [...prev, id]
    );
  };

  const handleRunDeepResearch = async (skipAi: boolean) => {
    if ((!osintTopic.trim() && !osintBrief.trim()) || runningDeepResearch) return;
    setRunningDeepResearch(true);
    setApiError(null);
    setExpansionSummary(null);
    try {
      const resp = await fetch('/api/research/deep-pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: osintTopic.trim(),
          rawIntel: osintBrief.trim(),
          sourceScope,
          liveOsvLookup: sourceScope === 'allowlisted_docs' && liveOsvLookup,
          wrappers: selectedWrappers,
          skipAi,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        aiAugmented?: boolean;
        aiNotice?: string | null;
        osvLookups?: Array<{ cve: string; status: string; summary: string }>;
        dossier?: DeepResearchDossier;
        error?: { message?: string } | string;
      };
      if (!resp.ok || !data.dossier) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || `Deep Research pipeline failed (${resp.status}).`;
        setApiError(msg);
        return;
      }

      const d = data.dossier;
      setDossier(d);
      setOsvLookups(Array.isArray(data.osvLookups) ? data.osvLookups : []);
      setDocs((prev) => [d.osintSuite.sourceDoc, ...prev.filter((doc) => doc.id !== d.osintSuite.sourceDoc.id)]);
      setExtraEntities((prev) => [...d.osintSuite.newEntities, ...prev].slice(0, 64));
      setExtraEdges((prev) => [...d.osintSuite.newEdges, ...prev].slice(0, 96));
      setLastIndicators(d.osintSuite.indicators ?? []);
      setExpansionSummary(
        `2-Hop Deep Research complete · ${d.mergedEntityCount} entities / ${d.mergedEdgeCount} edges · Winner: ${d.winnerStrategy.title}${
          data.aiAugmented ? ' (High Thinking gemini-helium)' : ''
        }`
      );
      if (mode === 'naive') setMode('mix');
    } catch (err: unknown) {
      setApiError(err instanceof Error ? err.message : 'Network error calling /api/research/deep-pipeline.');
    } finally {
      setRunningDeepResearch(false);
    }
  };

  const handleExportDossier = async () => {
    if (!dossier) return;
    const raw = JSON.stringify(dossier, null, 2);
    const sha256 = await sha256Hex(raw);
    const bundle = JSON.stringify({ manifest: { algorithm: 'SHA-256', sha256 }, dossier }, null, 2);
    const blob = new Blob([bundle], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${dossier.dossierId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Autonomous Defensive OSINT & Dynamic Graph Expansion Pipeline */}
      <section className="flex flex-col gap-3 rounded-lg border border-[#38BDF8]/30 bg-[#121721] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <Network className="h-4 w-4 text-[#38BDF8]" />
              Autonomous OSINT &amp; Dynamic Knowledge Graph Expansion
            </h3>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Extracts &amp; defangs CVEs, hashes, URLs, and IP ranges, links defensive runbooks, and dynamically expands the LightRAG graph.
            </p>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono text-[#94A3B8]">
            <span>+{extraEntities.length} expanded nodes</span>
            {extraEntities.length > 0 && (
              <button
                type="button"
                onClick={handleClearExpansions}
                className="text-[#FCA5A5] hover:underline"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            type="text"
            value={osintTopic}
            onChange={(e) => setOsintTopic(e.target.value)}
            aria-label="OSINT research topic"
            placeholder="Research topic or advisory title…"
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none sm:col-span-8"
          />
          <select
            value={sourceScope}
            aria-label="OSINT source scope"
            onChange={(e) => setSourceScope(e.target.value as 'offline_intel' | 'allowlisted_docs')}
            className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none sm:col-span-4"
          >
            <option value="offline_intel">offline_intel (zero egress)</option>
            <option value="allowlisted_docs">allowlisted_docs (read-only check)</option>
          </select>
        </div>

        <textarea
          rows={3}
          value={osintBrief}
          onChange={(e) => setOsintBrief(e.target.value)}
          aria-label="OSINT brief or advisory text"
          placeholder="Paste advisory notes, CVEs, SHA-256 digests, logs, or architecture intel to expand the knowledge graph…"
          spellCheck={false}
          className="w-full rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] p-3 font-mono text-xs leading-relaxed text-[#E2E8F0] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
        />

        {/* Autonomous OSINT Wrapper Integration Matrix */}
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] font-medium text-[#94A3B8]">
            Registered Defensive OSINT Tool Wrappers ({selectedWrappers.length}/{OSINT_WRAPPER_CATALOG.length} active)
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-5">
            {OSINT_WRAPPER_CATALOG.map((w) => {
              const active = selectedWrappers.includes(w.id);
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => toggleWrapper(w.id)}
                  title={w.purpose}
                  className={`flex flex-col items-start gap-0.5 rounded border px-2.5 py-2 text-left text-[11px] ${
                    active
                      ? 'border-[#38BDF8]/60 bg-[#38BDF8]/10 text-[#F8FAFC]'
                      : 'border-[rgba(148,163,184,0.16)] bg-[#0B0E14] text-[#64748B]'
                  }`}
                >
                  <span className="font-mono text-[10px] text-[#7DD3FC]">
                    {w.tier} · {w.egressMode}
                  </span>
                  <span className="font-medium leading-tight">{w.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setOsintTopic('Hybrid Gateway Hardening & CVE Triage');
                setOsintBrief(SAMPLE_OSINT_BRIEF);
                setApiError(null);
              }}
              className="rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50"
            >
              Load Sample OSINT Brief
            </button>

            {sourceScope === 'allowlisted_docs' && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={liveOsvLookup}
                  onChange={(e) => setLiveOsvLookup(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Live OSV CVE lookup (<span className="font-mono text-[#7DD3FC]">api.osv.dev</span>)</span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={expanding || runningDeepResearch || (!osintTopic.trim() && !osintBrief.trim())}
              onClick={() => void handleExpandGraph(true)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded border border-[rgba(148,163,184,0.22)] bg-[#0B0E14] px-3 text-xs font-medium text-[#CBD5E1] hover:border-[#38BDF8]/50 disabled:opacity-45"
            >
              <ShieldAlert className="h-3.5 w-3.5 text-[#38BDF8]" />
              <span>Expand Graph (Offline)</span>
            </button>
            <button
              type="button"
              disabled={runningDeepResearch || expanding || (!osintTopic.trim() && !osintBrief.trim())}
              onClick={() => void handleRunDeepResearch(true)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded border border-[#38BDF8]/50 bg-[#0B0E14] px-3.5 text-xs font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/10 disabled:opacity-45"
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>{runningDeepResearch ? 'Researching…' : 'Run Deep Research (2-Hop)'}</span>
            </button>
            <button
              type="button"
              disabled={runningDeepResearch || expanding || (!osintTopic.trim() && !osintBrief.trim())}
              onClick={() => void handleRunDeepResearch(false)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded bg-[#38BDF8] px-3.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Deep Research + AI</span>
            </button>
          </div>
        </div>

        {expansionSummary && (
          <div className="rounded border border-[#16A34A]/35 bg-[#16A34A]/10 px-3 py-2 text-xs text-[#86EFAC]">
            {expansionSummary}
          </div>
        )}

        {lastIndicators.length > 0 && (
          <div className="flex flex-wrap gap-2 text-[11px] font-mono">
            {lastIndicators.slice(0, 6).map((ind, idx) => (
              <span
                key={`${ind.type}-${idx}`}
                className="max-w-full break-all rounded border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2 py-1 text-[#CBD5E1]"
              >
                <span className={ind.type === 'cve' ? 'text-[#F87171]' : ind.scope === 'metadata' ? 'text-[#FCA5A5]' : 'text-[#22D3EE]'}>
                  {ind.type.toUpperCase()}
                </span>{' '}
                {ind.defanged.length > 28 ? `${ind.defanged.slice(0, 27)}…` : ind.defanged}
              </span>
            ))}
          </div>
        )}

        {dossier && (
          <div className="mt-1 flex flex-col gap-3 rounded-md border border-[rgba(148,163,184,0.16)] bg-[#0B0E14] p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(148,163,184,0.12)] pb-2.5">
              <div>
                <div className="font-semibold text-[#F8FAFC]">
                  Deep Research Dossier · Winner: {dossier.winnerStrategy.title} ({Math.round(dossier.winnerStrategy.compositeScore * 100)}%)
                </div>
                <p className="mt-1 leading-relaxed text-[#CBD5E1]">{dossier.executiveBrief}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onDispatchToAgentsDag && (
                  <button
                    type="button"
                    onClick={() => onDispatchToAgentsDag(dossier.recommendedMissionObjective)}
                    className="inline-flex items-center gap-1 rounded border border-[#38BDF8]/45 bg-[#121721] px-2.5 py-1.5 text-[11px] font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/10"
                  >
                    <span>Dispatch to SuperLAM DAG</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
                {onOpenCanvasWorkspace && (
                  <button
                    type="button"
                    onClick={onOpenCanvasWorkspace}
                    className="inline-flex items-center gap-1 rounded border border-[#16A34A]/45 bg-[#121721] px-2.5 py-1.5 text-[11px] font-medium text-[#86EFAC] hover:bg-[#16A34A]/10"
                  >
                    <span>Harden in Canvas</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleExportDossier()}
                  className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#121721] px-2.5 py-1.5 text-[11px] text-[#CBD5E1] hover:border-[#38BDF8]/50"
                >
                  <Download className="h-3 w-3" />
                  <span>Export Dossier (.json)</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="font-mono text-[11px] text-[#94A3B8]">Wrapper Execution Telemetry</div>
                {dossier.osintSuite.wrapperRuns.map((run) => (
                  <div
                    key={run.wrapperId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#121721] px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <span className="text-[#E2E8F0]">
                      <span className={run.status === 'completed' ? 'text-[#4ADE80]' : 'text-[#64748B]'}>
                        [{run.status}]
                      </span>{' '}
                      {run.wrapperId}
                    </span>
                    <span className="tabular-nums text-[#94A3B8]">
                      {run.findingsCount} findings · {run.durationMs} ms
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="font-mono text-[11px] text-[#94A3B8]">
                  Graph Hotspots &amp; Unmitigated Coverage Gaps ({dossier.osintSuite.coverage.coverageGaps.length})
                </div>
                {dossier.osintSuite.coverage.hotspots.slice(0, 3).map((h) => (
                  <div key={h.id} className="flex items-center justify-between rounded bg-[#121721] px-2.5 py-1.5 text-[11px]">
                    <span className="font-mono text-[#7DD3FC]">{h.label}</span>
                    <span className="font-mono tabular-nums text-[#94A3B8]">
                      {h.type} · deg {h.degree}
                    </span>
                  </div>
                ))}
                {dossier.osintSuite.coverage.coverageGaps.slice(0, 2).map((gap) => (
                  <div key={gap.entityId} className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/8 px-2.5 py-1.5 text-[11px] text-[#FDE68A]">
                    Gap ({gap.label}): {gap.reason}
                  </div>
                ))}
                {osvLookups.map((item) => (
                  <div key={item.cve} className="rounded border border-[#38BDF8]/30 bg-[#121721] px-2.5 py-1.5 text-[11px] text-[#CBD5E1]">
                    <span className="font-mono text-[#7DD3FC]">{item.cve}</span> ({item.status}): {item.summary}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
      {/* Query + Mode Controls */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="GraphRAG query"
              placeholder="Query chunks and knowledge graph…"
              className="min-h-[40px] w-full rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] pl-9 pr-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={synthesizing || !query.trim()}
            onClick={() => void handleSynthesize()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{synthesizing ? 'Synthesizing…' : 'Synthesize Answer'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded bg-[#0B0E14] p-1" role="group" aria-label="LightRAG mode">
            {(['mix', 'hybrid', 'local', 'global', 'naive'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  mode === m ? 'bg-[#181F2C] text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <span className="font-mono text-xs tabular-nums text-[#64748B]">
            {docs.length} docs · {result.chunks.length} chunks · {result.entities.length} entities · {result.edges.length} edges
          </span>
        </div>

        {apiError && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{apiError}</span>
          </div>
        )}
      </div>

      {synthesis && (
        <div className="rounded-lg border border-[#38BDF8]/35 bg-[#0F141D] p-4">
          <div className="text-xs font-medium text-[#7DD3FC]">Grounded synthesis ({mode})</div>
          <div className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#E2E8F0]">{synthesis}</div>
        </div>
      )}

      {/* Knowledge Graph + Ranked Chunks */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="flex flex-col rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4 lg:col-span-6">
          <div className="mb-2 flex items-center justify-between text-xs">
            <h3 className="font-semibold text-[#F8FAFC]">LightRAG Knowledge Subgraph</h3>
            {selectedEntityId && (
              <button
                type="button"
                onClick={() => setSelectedEntityId(null)}
                className="text-[#7DD3FC] hover:underline"
              >
                Clear highlight
              </button>
            )}
          </div>
          {mode === 'naive' ? (
            <div className="flex h-[300px] items-center justify-center rounded bg-[#0B0E14] px-6 text-center text-xs text-[#94A3B8]">
              Naive vector-only mode disables Knowledge Graph traversal. Switch to mix or hybrid to inspect entity relations.
            </div>
          ) : result.entities.length === 0 ? (
            <div className="flex h-[300px] items-center justify-center rounded bg-[#0B0E14] text-xs text-[#94A3B8]">
              Ingest documents mentioning system services, models, or policies to populate the graph.
            </div>
          ) : (
            <svg
              viewBox="0 0 480 300"
              className="h-[300px] w-full rounded bg-[#0B0E14]"
              role="img"
              aria-label="Extracted LightRAG knowledge graph"
            >
              {result.edges.map((edge) => {
                const a = nodePositions.get(edge.source);
                const b = nodePositions.get(edge.target);
                if (!a || !b) return null;
                const active =
                  !selectedEntityId || edge.source === selectedEntityId || edge.target === selectedEntityId;
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${edge.relation}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={active ? 'rgba(56,189,248,0.45)' : 'rgba(148,163,184,0.12)'}
                    strokeWidth={Math.min(3, 1 + edge.weight * 0.5)}
                  />
                );
              })}
              {result.entities.map((entity) => {
                const pos = nodePositions.get(entity.id);
                if (!pos) return null;
                const isSelected = selectedEntityId === entity.id;
                const color = TYPE_COLORS[entity.type] ?? '#94A3B8';
                return (
                  <g
                    key={entity.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${entity.label} (${entity.type})`}
                    aria-pressed={isSelected}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    className="cursor-pointer focus:outline-none"
                    onClick={() => setSelectedEntityId(isSelected ? null : entity.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedEntityId(isSelected ? null : entity.id);
                      }
                    }}
                  >
                    <title>{`${entity.label} (${entity.type})`}</title>
                    <circle
                      r={isSelected ? 11 : 7}
                      fill={color}
                      fillOpacity={selectedEntityId && !isSelected ? 0.35 : 0.92}
                      stroke={isSelected ? '#F8FAFC' : '#0B0E14'}
                      strokeWidth={2}
                    />
                    <text
                      y={pos.y > 150 ? 18 : -11}
                      textAnchor="middle"
                      fill={selectedEntityId && !isSelected ? '#64748B' : '#E2E8F0'}
                      fontSize="9"
                      fontFamily="DM Sans, sans-serif"
                    >
                      {entity.label.length > 14 ? `${entity.label.slice(0, 13)}…` : entity.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#94A3B8]">
            <span>Services: sky</span>
            <span>Models: amber</span>
            <span>Networks: violet</span>
            <span>Policies: green</span>
            <span>CVEs: red</span>
            <span>Indicators: cyan</span>
          </div>
        </section>

        <section className="flex flex-col gap-2.5 lg:col-span-6">
          {result.chunks.map((chunk, i) => (
            <article key={chunk.id} className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <span className="text-[#7DD3FC]">
                  #{i + 1} · {chunk.id}
                </span>
                <span className="tabular-nums text-[#94A3B8]">
                  dense {chunk.denseScore.toFixed(2)} · sparse {chunk.sparseScore.toFixed(2)} · rerank {chunk.rerankScore.toFixed(2)}
                </span>
              </div>
              <p className="mt-1.5 break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-[#CBD5E1]">{chunk.text}</p>
            </article>
          ))}
        </section>
      </div>

      {/* Document Ingestion Form & Corpus */}
      <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <h3 className="text-sm font-semibold text-[#F8FAFC]">Ingest document into GraphRAG corpus</h3>
        <form onSubmit={handleIngest} className="mt-3 flex flex-col gap-2.5">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Document title (e.g. Audio Pod Architecture)"
              aria-label="GraphRAG document title"
              className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] sm:w-64"
            />
            <input
              type="text"
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder="Paste text mentioning Qdrant, Tailscale, Semgrep, Qwen3, Kokoro-82M…"
              aria-label="GraphRAG document content"
              className="min-h-[38px] flex-1 rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B]"
            />
            <button
              type="submit"
              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
            >
              <Plus className="h-3.5 w-3.5" />
              Ingest
            </button>
          </div>
          {formError && <p className="text-xs text-[#FCA5A5]">{formError}</p>}
        </form>

        <div className="mt-3 flex flex-wrap gap-3 border-t border-[rgba(148,163,184,0.12)] pt-3 text-xs text-[#94A3B8]">
          {docs.map((d) => (
            <span key={d.id} className="inline-flex items-center gap-2">
              <span className="text-[#CBD5E1]">{d.title}</span>
              {docs.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleDeleteDoc(d.id)}
                  aria-label={`Delete corpus doc ${d.title}`}
                  className="text-[#FCA5A5] hover:opacity-80"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
