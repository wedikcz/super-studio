import { useState, useMemo } from 'react';
import { GitCompare, Play, RotateCcw, AlertCircle, Check, FlaskConical, ShieldAlert, LayoutPanelLeft } from 'lucide-react';
import type { ArtifactDoc, DiffHunk } from '../lib/contracts';
import { applyUnifiedDiffHunks, buildUnifiedDiffHunk, sha256Hex } from '../lib/diffPatcher';
import { SandboxPanel } from './SandboxPanel';
import { KnowledgePanel } from './KnowledgePanel';
import { CanvasWorkspacePanel } from './CanvasWorkspacePanel';

interface CanvasViewProps {
  artifacts: ArtifactDoc[];
  selectedId: string;
  onSelectId: (id: string) => void;
  onUpdateArtifact: (updated: ArtifactDoc) => void;
  isMobileLayout: boolean;
}

const OFFLINE_PATCH_TEMPLATES: Array<{ label: string; apply: (doc: ArtifactDoc) => { text: string; summary: string } }> = [
  {
    label: 'Add zero-egress notice banner',
    apply: (doc) => {
      if (doc.kind === 'html') {
        const marker = '</body>';
        const snippet = `\n  <div style="margin-top:12px;padding:10px 14px;border:1px solid rgba(22,163,74,0.45);background:rgba(22,163,74,0.08);border-radius:8px;font-size:12px;color:#BBF7D0;">Verified opaque-origin sandbox · allow-same-origin omitted · read-only mounts active</div>\n`;
        return {
          text: doc.content.includes(marker) ? doc.content.replace(marker, `${snippet}${marker}`) : `${doc.content}${snippet}`,
          summary: 'Added zero-egress opaque-origin verification footer',
        };
      }
      return {
        text: `${doc.content}\n\n## Sandbox Isolation\nOpaque-origin preview enabled without \`allow-same-origin\`.`,
        summary: 'Appended sandbox isolation section',
      };
    },
  },
  {
    label: 'Append Tailscale ACL note',
    apply: (doc) => ({
      text:
        doc.kind === 'html'
          ? doc.content.replace(
              'Mutual bearer auth + circuit breaker fallback.',
              'Mutual bearer auth (hmac.compare_digest) + tag:vps-control → tag:gpu-worker ACL + circuit breaker fallback.'
            )
          : `${doc.content}\n- Tailscale ACL restricts initiation strictly from \`tag:vps-control\` to \`tag:gpu-worker\`.`,
      summary: 'Clarified Tailscale one-way ACL enforcement',
    }),
  },
];

export function CanvasView({
  artifacts,
  selectedId,
  onSelectId,
  onUpdateArtifact,
  isMobileLayout,
}: CanvasViewProps) {
  const activeDoc = useMemo(
    () => artifacts.find((a) => a.id === selectedId) ?? artifacts[0],
    [artifacts, selectedId]
  );

  const [draft, setDraft] = useState<string>(activeDoc?.content ?? '');
  const [instruction, setInstruction] = useState('');
  const [pendingHunk, setPendingHunk] = useState<{ hunk: DiffHunk; updatedContent: string; summary: string } | null>(null);
  const [patching, setPatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'preview' | 'editor'>('preview');
  const [canvasMode, setCanvasMode] = useState<'preview' | 'sandbox' | 'knowledge'>('preview');
  const [previewSubMode, setPreviewSubMode] = useState<'workspace' | 'single'>('workspace');

  const selectDoc = (doc: ArtifactDoc) => {
    onSelectId(doc.id);
    setDraft(doc.content);
    setPendingHunk(null);
    setError(null);
  };

  if (!activeDoc) {
    return (
      <div className="mx-auto max-w-4xl px-6 py-12 text-center text-sm text-[#94A3B8]">
        No artifacts yet. Ask Executive Chat to generate an HTML or Markdown artifact to populate the live Canvas.
      </div>
    );
  }

  const commitContent = async (newContent: string, summary: string, hunkCount: number) => {
    const hash = await sha256Hex(newContent);
    const nextRev = activeDoc.currentRevision + 1;
    const updated: ArtifactDoc = {
      ...activeDoc,
      content: newContent,
      currentRevision: nextRev,
      updatedAt: new Date().toISOString(),
      revisions: [
        {
          revision: nextRev,
          content: newContent,
          sha256: hash,
          summary,
          appliedHunksCount: hunkCount,
          createdAt: new Date().toISOString(),
        },
        ...activeDoc.revisions,
      ],
    };
    onUpdateArtifact(updated);
    setDraft(newContent);
    setPendingHunk(null);
    setError(null);
  };

  const handleStageManualDiff = () => {
    const hunk = buildUnifiedDiffHunk(activeDoc.content, draft, 'Manual inline edit');
    if (!hunk) {
      setError('No changes detected relative to the active revision.');
      return;
    }
    setError(null);
    setPendingHunk({ hunk, updatedContent: draft, summary: 'Manual inline revision' });
  };

  const handleRequestAiDiff = async () => {
    const prompt = instruction.trim();
    if (!prompt || patching) return;
    setPatching(true);
    setError(null);
    try {
      const resp = await fetch('/api/canvas/diff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: activeDoc.content, instruction: prompt, kind: activeDoc.kind }),
      });
      const data = (await resp.json()) as { summary?: string; updatedContent?: string; error?: string };
      if (!resp.ok || data.error || !data.updatedContent) {
        setError(data.error || `Diff request failed (${resp.status}).`);
        return;
      }
      const hunk = buildUnifiedDiffHunk(activeDoc.content, data.updatedContent, data.summary || prompt);
      if (!hunk) {
        setError('Proposed edit produced no line changes.');
        return;
      }
      setPendingHunk({ hunk, updatedContent: data.updatedContent, summary: data.summary || prompt });
      setInstruction('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/canvas/diff.');
    } finally {
      setPatching(false);
    }
  };

  const handleQuickPatch = (template: (typeof OFFLINE_PATCH_TEMPLATES)[number]) => {
    const res = template.apply(activeDoc);
    const hunk = buildUnifiedDiffHunk(activeDoc.content, res.text, res.summary);
    if (!hunk) {
      setError('Quick patch is already applied to this revision.');
      return;
    }
    setError(null);
    setPendingHunk({ hunk, updatedContent: res.text, summary: res.summary });
  };

  const handleApplyPendingHunk = async () => {
    if (!pendingHunk) return;
    const patched = applyUnifiedDiffHunks(activeDoc.content, [pendingHunk.hunk]);
    const finalContent = patched.appliedCleanly ? patched.content : pendingHunk.updatedContent;
    await commitContent(finalContent, pendingHunk.summary, 1);
  };

  const currentHashShort = activeDoc.revisions[0]?.sha256.slice(0, 12) ?? 'pending';

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
            {canvasMode === 'preview'
              ? 'Live Artifacts & Canvas'
              : canvasMode === 'sandbox'
              ? 'Parallel Test Sandbox'
              : 'Defensive Knowledge & Intel'}
          </h1>
          <p className="mt-1 text-sm text-[#94A3B8]">
            {canvasMode === 'preview' ? (
              <>
                Sandboxed opaque-origin iframe preview (<code className="text-[#CBD5E1]">sandbox=&quot;allow-scripts&quot;</code>) with unified-diff patching and SHA-256 revisions.
              </>
            ) : canvasMode === 'sandbox' ? (
              'Isolated multi-file Jest, Pytest, and node:test execution with bounded concurrency, scrubbed env, and honest runtime reporting.'
            ) : (
              'Offline public-indicator (IOC / CVE / hash) extraction, defanging, and curated defensive engineering runbooks.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-md bg-[#121721] p-1" role="tablist" aria-label="Canvas workspace modes">
          <button
            type="button"
            role="tab"
            aria-selected={canvasMode === 'preview'}
            onClick={() => setCanvasMode('preview')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              canvasMode === 'preview' ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <LayoutPanelLeft className="h-3.5 w-3.5" />
            Live Preview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={canvasMode === 'sandbox'}
            onClick={() => setCanvasMode('sandbox')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              canvasMode === 'sandbox' ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            Test Sandbox
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={canvasMode === 'knowledge'}
            onClick={() => setCanvasMode('knowledge')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              canvasMode === 'knowledge' ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Knowledge &amp; Intel
          </button>
        </div>
      </div>

      {canvasMode === 'sandbox' && <SandboxPanel />}
      {canvasMode === 'knowledge' && <KnowledgePanel />}

      {canvasMode === 'preview' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-md bg-[#121721] p-1" role="group" aria-label="Canvas editor scope">
              <button
                type="button"
                onClick={() => setPreviewSubMode('workspace')}
                className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
                  previewSubMode === 'workspace' ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Multi-File Workspace &amp; Tree Diff
              </button>
              <button
                type="button"
                onClick={() => setPreviewSubMode('single')}
                className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
                  previewSubMode === 'single' ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Single Chat Artifact
              </button>
            </div>
            {previewSubMode === 'single' && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8] tabular-nums">
                <span>Revision {activeDoc.currentRevision}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">sha256: {currentHashShort}</span>
              </div>
            )}
          </div>

          {previewSubMode === 'workspace' ? (
            <CanvasWorkspacePanel isMobileLayout={isMobileLayout} />
          ) : (
            <>

      {/* Artifact selector bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-md bg-[#121721] p-1" role="tablist" aria-label="Workspace artifacts">
          {artifacts.map((doc) => (
            <button
              key={doc.id}
              type="button"
              role="tab"
              aria-selected={doc.id === activeDoc.id}
              onClick={() => selectDoc(doc)}
              className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                doc.id === activeDoc.id ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {doc.title}
            </button>
          ))}
        </div>

        {isMobileLayout && (
          <div className="flex items-center gap-1 rounded-md bg-[#121721] p-1">
            <button
              type="button"
              onClick={() => setMobileTab('preview')}
              className={`rounded px-3 py-1.5 text-xs font-medium ${
                mobileTab === 'preview' ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8]'
              }`}
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('editor')}
              className={`rounded px-3 py-1.5 text-xs font-medium ${
                mobileTab === 'editor' ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8]'
              }`}
            >
              Diff Editor
            </button>
          </div>
        )}
      </div>

      {/* Patch instruction toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="canvas-diff-instruction" className="sr-only">
            Inline diff edit instruction
          </label>
          <input
            id="canvas-diff-instruction"
            type="text"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Describe a targeted diff edit (requires GEMINI_API_KEY) or use offline quick patches below…"
            className="min-h-[40px] flex-1 rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
          <button
            type="button"
            disabled={patching || !instruction.trim()}
            onClick={() => void handleRequestAiDiff()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <GitCompare className="h-3.5 w-3.5 shrink-0" />
            <span>{patching ? 'Generating…' : 'Propose Diff'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[#64748B]">Offline quick patches:</span>
          {OFFLINE_PATCH_TEMPLATES.map((tpl) => (
            <button
              key={tpl.label}
              type="button"
              onClick={() => handleQuickPatch(tpl)}
              className="whitespace-nowrap rounded border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50 hover:text-[#F8FAFC]"
            >
              {tpl.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Pending Diff Review Banner */}
      {pendingHunk && (
        <section className="rounded-lg border border-[#38BDF8]/40 bg-[#121721] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Staged unified diff hunk</h2>
              <p className="mt-0.5 font-mono text-xs text-[#7DD3FC]">
                {pendingHunk.hunk.hunkHeader} · {pendingHunk.summary}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingHunk(null)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[rgba(148,163,184,0.2)] px-3 py-1.5 text-xs text-[#CBD5E1] hover:bg-[#181F2C]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Discard
              </button>
              <button
                type="button"
                onClick={() => void handleApplyPendingHunk()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-[#F8FAFC] hover:bg-[#15803D]"
              >
                <Check className="h-3.5 w-3.5" />
                Apply Revision
              </button>
            </div>
          </div>
          <pre className="mt-3 max-h-56 overflow-auto rounded-md bg-[#0B0E14] p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
            {pendingHunk.hunk.oldLines.map((line, i) => (
              <div key={`o-${i}`} className="bg-[#DC2626]/15 px-2 text-[#FCA5A5]">
                - {line}
              </div>
            ))}
            {pendingHunk.hunk.newLines.map((line, i) => (
              <div key={`n-${i}`} className="bg-[#16A34A]/15 px-2 text-[#86EFAC]">
                + {line}
              </div>
            ))}
          </pre>
        </section>
      )}

      {/* Split-screen Editor & Preview */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
        {(!isMobileLayout || mobileTab === 'editor') && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5">
              <span className="text-xs font-medium text-[#CBD5E1]">Source ({activeDoc.kind})</span>
              <button
                type="button"
                onClick={handleStageManualDiff}
                className="inline-flex items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] px-2.5 py-1 text-xs text-[#E2E8F0] hover:border-[#38BDF8]/50"
              >
                <Play className="h-3 w-3" />
                Stage Diff
              </button>
            </div>
            <label htmlFor="canvas-source-editor" className="sr-only">
              Artifact source code editor
            </label>
            <textarea
              id="canvas-source-editor"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              className="min-h-[420px] flex-1 resize-none bg-[#0B0E14] p-4 font-mono text-xs leading-relaxed text-[#E2E8F0] focus:outline-none"
            />
          </div>
        )}

        {(!isMobileLayout || mobileTab === 'preview') && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5">
              <span className="text-xs font-medium text-[#CBD5E1]">Live Sandboxed Preview</span>
              <span className="font-mono text-[11px] text-[#64748B]">opaque-origin iframe</span>
            </div>
            {activeDoc.kind === 'html' ? (
              <iframe
                title={`Preview of ${activeDoc.title}`}
                sandbox="allow-scripts"
                srcDoc={activeDoc.content}
                className="min-h-[420px] w-full flex-1 bg-[#0B0E14]"
              />
            ) : (
              <pre className="min-h-[420px] flex-1 overflow-auto whitespace-pre-wrap bg-[#0B0E14] p-5 font-mono text-xs leading-relaxed text-[#CBD5E1]">
                {activeDoc.content}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Revision History Table */}
      <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead>
            <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
              <th className="px-4 py-2.5 font-medium">Rev</th>
              <th className="px-4 py-2.5 font-medium">Summary</th>
              <th className="px-4 py-2.5 font-medium">SHA-256</th>
              <th className="px-4 py-2.5 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {activeDoc.revisions.map((rev) => (
              <tr key={rev.revision} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0 hover:bg-[#181F2C]/60">
                <td className="px-4 py-2.5 font-mono tabular-nums text-[#F8FAFC]">r{rev.revision}</td>
                <td className="px-4 py-2.5 text-[#CBD5E1]">{rev.summary}</td>
                <td className="px-4 py-2.5 font-mono text-[#64748B]">{rev.sha256.slice(0, 16)}…</td>
                <td className="px-4 py-2.5 text-right">
                  {rev.revision === activeDoc.currentRevision ? (
                    <span className="text-[#7DD3FC]">Active</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void commitContent(rev.content, `Restored r${rev.revision}`, 0)}
                      className="text-[#CBD5E1] underline-offset-2 hover:text-[#F8FAFC] hover:underline"
                    >
                      Restore
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
