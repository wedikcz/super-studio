import { useMemo, useState } from 'react';
import { ShieldAlert, Search, Copy, Check, BookOpen, Sparkles, AlertCircle, Lock } from 'lucide-react';
import {
  DEFENSIVE_RUNBOOKS,
  SAMPLE_ADVISORY_LOG,
  searchDefensiveRunbooks,
  type DefensiveRunbook,
  type ExtractedIndicator,
} from '../lib/defensiveKnowledge';

interface TriageResponse {
  ok: boolean;
  model: string | null;
  aiAugmented: boolean;
  aiSummary: string | null;
  aiNotice: string | null;
  indicators: ExtractedIndicator[];
  relatedRunbooks: DefensiveRunbook[];
  error?: string;
}

const SCOPE_STYLES: Record<ExtractedIndicator['scope'], string> = {
  metadata: 'text-[#FCA5A5]',
  private_reserved: 'text-[#FDE68A]',
  advisory_id: 'text-[#7DD3FC]',
  hash: 'text-[#CBD5E1]',
  public: 'text-[#94A3B8]',
};

export function KnowledgePanel() {
  const [rawText, setRawText] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [triage, setTriage] = useState<TriageResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [runbookQuery, setRunbookQuery] = useState<string>('');

  const filteredRunbooks = useMemo(() => searchDefensiveRunbooks(runbookQuery), [runbookQuery]);

  const runTriage = async (skipAi: boolean) => {
    const payloadText = rawText.trim();
    if (!payloadText || running) return;
    setRunning(true);
    setError(null);
    try {
      const resp = await fetch('/api/knowledge/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payloadText, skipAi }),
      });
      const data = (await resp.json()) as TriageResponse;
      if (!resp.ok || data.error) {
        setError(data.error || `Triage request failed (${resp.status}).`);
        return;
      }
      setTriage(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/knowledge/triage.');
    } finally {
      setRunning(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard blocked in restricted contexts
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Offline Indicator Hygiene & Advisory Triage */}
      <section className="flex flex-col gap-4 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-col justify-between gap-2 border-b border-[rgba(148,163,184,0.12)] pb-3 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <ShieldAlert className="h-4 w-4 text-[#38BDF8]" />
              Offline Public-Indicator Hygiene &amp; Advisory Triage
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Extracts and defangs URLs, IPv4 ranges, CVEs, domains, and SHA-256/MD5 digests locally with zero outbound network probing.
            </p>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[#86EFAC]">
            <Lock className="h-3.5 w-3.5" />
            <span>defensive-only · zero egress</span>
          </div>
        </div>

        <label htmlFor="knowledge-advisory-input" className="sr-only">
          Advisory or log snippet to triage
        </label>
        <textarea
          id="knowledge-advisory-input"
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="Paste a security advisory, container warning log, CVE notice, or hash list to extract & defang safely…"
          rows={5}
          spellCheck={false}
          className="w-full resize-y rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] p-3 font-mono text-xs leading-relaxed text-[#E2E8F0] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setRawText(SAMPLE_ADVISORY_LOG);
              setError(null);
            }}
            className="whitespace-nowrap rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 py-2 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50 hover:text-[#F8FAFC]"
          >
            Load Sample Advisory
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={running || !rawText.trim()}
              onClick={() => void runTriage(true)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-md border border-[#38BDF8]/40 bg-[#0B0E14] px-3.5 py-1.5 text-xs font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/10 disabled:opacity-45"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Extract &amp; Defang (Offline)
            </button>
            <button
              type="button"
              disabled={running || !rawText.trim()}
              onClick={() => void runTriage(false)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-md bg-[#38BDF8] px-3.5 py-1.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {running ? 'Analyzing…' : 'Extract + AI Triage'}
            </button>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {triage && (
          <div className="flex flex-col gap-4 border-t border-[rgba(148,163,184,0.12)] pt-4">
            {triage.aiSummary && (
              <div className="rounded-md border border-[#38BDF8]/30 bg-[#0B0E14] p-3.5">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[#7DD3FC]">
                  <span>Defensive AI Triage Summary</span>
                  <span className="font-mono text-[#64748B]">{triage.model}</span>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#E2E8F0]">
                  {triage.aiSummary}
                </pre>
              </div>
            )}

            {triage.aiNotice && (
              <p className="text-xs text-[#94A3B8]">{triage.aiNotice}</p>
            )}

            {triage.indicators.length > 0 ? (
              <div className="overflow-x-auto rounded-md border border-[rgba(148,163,184,0.14)] bg-[#0B0E14]">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
                      <th className="px-3.5 py-2 font-medium">Type</th>
                      <th className="px-3.5 py-2 font-medium">Defanged Value</th>
                      <th className="px-3.5 py-2 font-medium">Scope</th>
                      <th className="px-3.5 py-2 font-medium">Defensive Note</th>
                      <th className="px-3.5 py-2 text-right font-medium">Copy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {triage.indicators.map((ind, idx) => {
                      const key = `${ind.type}-${idx}`;
                      return (
                        <tr key={key} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                          <td className="px-3.5 py-2 font-mono uppercase text-[#CBD5E1]">{ind.type}</td>
                          <td className="px-3.5 py-2 font-mono text-[#F8FAFC] break-all">{ind.defanged}</td>
                          <td className={`px-3.5 py-2 font-mono ${SCOPE_STYLES[ind.scope]}`}>{ind.scope}</td>
                          <td className="px-3.5 py-2 text-[#94A3B8]">{ind.note}</td>
                          <td className="px-3.5 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => void copyValue(key, ind.defanged)}
                              aria-label={`Copy defanged ${ind.defanged}`}
                              className="inline-flex items-center gap-1 rounded border border-[rgba(148,163,184,0.2)] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#38BDF8]/50"
                            >
                              {copiedKey === key ? (
                                <Check className="h-3 w-3 text-[#4ADE80]" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-[#94A3B8]">No standard URL, IPv4, domain, CVE, or hash indicators matched.</p>
            )}
          </div>
        )}
      </section>

      {/* Defensive Engineering Knowledge Vault */}
      <section className="flex flex-col gap-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <BookOpen className="h-4 w-4 text-[#38BDF8]" />
              Defensive Engineering Knowledge Vault
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8] tabular-nums">
              Showing {filteredRunbooks.length} of {DEFENSIVE_RUNBOOKS.length} curated architecture &amp; security runbooks.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
            <input
              type="search"
              value={runbookQuery}
              onChange={(e) => setRunbookQuery(e.target.value)}
              placeholder="Filter runbooks (jest, sbom, acl…)"
              aria-label="Filter defensive runbooks"
              className="min-h-[38px] w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#121721] pl-9 pr-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredRunbooks.map((rb) => (
            <article
              key={rb.id}
              className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono uppercase tracking-wider text-[#7DD3FC]">
                  <span>{rb.category.replace('_', ' ')}</span>
                  <span className="text-[#64748B]">{rb.tags.slice(0, 3).join(' · ')}</span>
                </div>
                <h3 className="mt-1 text-sm font-semibold text-[#F8FAFC]">{rb.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#94A3B8]">{rb.summary}</p>
              </div>
              <ul className="space-y-1.5 border-t border-[rgba(148,163,184,0.1)] pt-3 text-xs text-[#CBD5E1]">
                {rb.checklist.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#38BDF8]" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>

        {filteredRunbooks.length === 0 && (
          <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-6 text-center text-xs text-[#94A3B8]">
            No runbooks matched &quot;{runbookQuery}&quot;.
          </div>
        )}
      </section>
    </div>
  );
}
