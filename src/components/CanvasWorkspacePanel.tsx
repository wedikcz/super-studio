import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder,
  FolderOpen,
  FileCode2,
  Plus,
  Trash2,
  GitCompare,
  Check,
  RotateCcw,
  AlertCircle,
  Sparkles,
  ChevronRight,
  ChevronDown,
  ShieldAlert,
  Download,
} from 'lucide-react';
import {
  OFFLINE_MULTI_FILE_PATCHES,
  SEED_CANVAS_WORKSPACE,
  applyMultiFilePatchPlan,
  buildFileTree,
  buildMultiFilePatchPlan,
  inferWorkspaceLanguage,
  validateWorkspacePath,
  type FileTreeNode,
  type MultiFilePatchPlan,
  type WorkspaceFile,
} from '../lib/workspaceTree';
import { sha256Hex } from '../lib/diffPatcher';
import { runDeterministicSastScan } from '../lib/sastScanner';
import type { DefensiveFinding } from '../lib/contracts';

interface WorkspaceRevision {
  revision: number;
  summary: string;
  sha256: string;
  fileCount: number;
  files: WorkspaceFile[];
  createdAt: string;
}

export function CanvasWorkspacePanel({ isMobileLayout }: { isMobileLayout: boolean }) {
  const [files, setFiles] = useState<WorkspaceFile[]>(() => SEED_CANVAS_WORKSPACE.map((f) => ({ ...f })));
  const [selectedPath, setSelectedPath] = useState<string>('index.html');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({
    styles: true,
    src: true,
    infra: true,
    docs: true,
    config: true,
  });
  const [newPathInput, setNewPathInput] = useState('');
  const [treeError, setTreeError] = useState<string | null>(null);

  const [instruction, setInstruction] = useState('');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPlan, setPendingPlan] = useState<MultiFilePatchPlan | null>(null);
  const [acceptedPaths, setAcceptedPaths] = useState<Set<string>>(new Set());
  const [expandedPatches, setExpandedPatches] = useState<Record<string, boolean>>({});
  const [mobilePane, setMobilePane] = useState<'preview' | 'editor' | 'tree'>('preview');
  const [sastFindings, setSastFindings] = useState<DefensiveFinding[] | null>(null);
  const [syncStatus, setSyncStatus] = useState<'synced' | 'saving' | 'error'>('synced');
  const saveTimerRef = useRef<number | null>(null);

  const [revisions, setRevisions] = useState<WorkspaceRevision[]>([
    {
      revision: 1,
      summary: 'Initial 5-file hybrid workspace snapshot',
      sha256: 'seed000000000001',
      fileCount: SEED_CANVAS_WORKSPACE.length,
      files: SEED_CANVAS_WORKSPACE.map((f) => ({ ...f })),
      createdAt: new Date().toISOString(),
    },
  ]);

  const syncWorkspaceToServer = async (nextFiles: WorkspaceFile[], action: 'save' | 'reset' = 'save') => {
    setSyncStatus('saving');
    try {
      const resp = await fetch('/api/canvas/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'reset' ? { action: 'reset' } : { action: 'save', files: nextFiles }),
      });
      const data = (await resp.json()) as { ok?: boolean; files?: WorkspaceFile[] };
      if (resp.ok && data.ok && Array.isArray(data.files)) {
        if (action === 'reset') {
          setFiles(data.files);
          setSelectedPath(data.files[0]?.path ?? 'index.html');
        }
        setSyncStatus('synced');
      } else {
        setSyncStatus('error');
      }
    } catch {
      setSyncStatus('error');
    }
  };

  useEffect(() => {
    let active = true;
    fetch('/api/canvas/workspace')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; files?: WorkspaceFile[] } | null) => {
        if (active && d?.ok && Array.isArray(d.files) && d.files.length > 0) {
          setFiles(d.files);
          if (!d.files.some((f) => f.path === 'index.html')) {
            setSelectedPath(d.files[0].path);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const scheduleEditorSave = (nextFiles: WorkspaceFile[]) => {
    setSyncStatus('saving');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void syncWorkspaceToServer(nextFiles, 'save');
    }, 650);
  };

  const tree = useMemo(() => buildFileTree(files), [files]);
  const activeFile = useMemo(
    () => files.find((f) => f.path === selectedPath) ?? files[0] ?? null,
    [files, selectedPath]
  );
  const previewHtmlFile = useMemo(
    () => (activeFile?.language === 'html' ? activeFile : files.find((f) => f.language === 'html') ?? null),
    [activeFile, files]
  );

  const modifiedInPlan = useMemo(
    () => new Map(pendingPlan?.patches.map((p) => [p.filePath, p.action]) ?? []),
    [pendingPlan]
  );

  const stagePlan = (plan: MultiFilePatchPlan) => {
    setPendingPlan(plan);
    setAcceptedPaths(new Set(plan.patches.map((p) => p.filePath)));
    const nextOpen: Record<string, boolean> = {};
    for (const p of plan.patches) nextOpen[p.filePath] = true;
    setExpandedPatches(nextOpen);
    setError(null);
  };

  const handleRequestAiMultiDiff = async () => {
    const prompt = instruction.trim();
    if (!prompt || generating) return;
    setGenerating(true);
    setError(null);
    try {
      const resp = await fetch('/api/canvas/multi-diff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: prompt, files: files.map(({ path, content }) => ({ path, content })) }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        plan?: MultiFilePatchPlan;
        error?: { message?: string } | string;
      };
      if (!resp.ok || !data.plan) {
        const msg = typeof data.error === 'string' ? data.error : data.error?.message;
        setError(msg || `Multi-file diff request failed (${resp.status}).`);
        return;
      }
      stagePlan(data.plan);
      setInstruction('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/canvas/multi-diff.');
    } finally {
      setGenerating(false);
    }
  };

  const handleOfflinePatch = (tpl: (typeof OFFLINE_MULTI_FILE_PATCHES)[number]) => {
    const changes = tpl.generate(files);
    const res = buildMultiFilePatchPlan(files, changes, tpl.summary, 'offline_template');
    if (!res.ok) {
      setError(res.error);
      return;
    }
    stagePlan(res.plan);
  };

  const handleApplySelected = async () => {
    if (!pendingPlan || acceptedPaths.size === 0) return;
    const nextFiles = applyMultiFilePatchPlan(files, pendingPlan, acceptedPaths);
    const digest = await sha256Hex(JSON.stringify(nextFiles));
    const nextRev = (revisions[0]?.revision ?? 0) + 1;
    setFiles(nextFiles);
    void syncWorkspaceToServer(nextFiles, 'save');
    setRevisions((prev) => [
      {
        revision: nextRev,
        summary: `${pendingPlan.summary} (${acceptedPaths.size} file${acceptedPaths.size === 1 ? '' : 's'})`,
        sha256: digest,
        fileCount: nextFiles.length,
        files: nextFiles.map((f) => ({ ...f })),
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);
    if (!nextFiles.some((f) => f.path === selectedPath)) {
      setSelectedPath(nextFiles[0]?.path ?? '');
    }
    setPendingPlan(null);
    setAcceptedPaths(new Set());
  };

  const handleAddFile = () => {
    const valid = validateWorkspacePath(newPathInput);
    if (!valid.ok) {
      setTreeError(valid.error);
      return;
    }
    const normalized = valid.normalized;
    if (files.some((f) => f.path === normalized)) {
      setTreeError(`File "${normalized}" already exists.`);
      return;
    }
    const nextFile: WorkspaceFile = {
      path: normalized,
      language: inferWorkspaceLanguage(normalized),
      content: `// Created ${normalized}\n`,
    };
    const nextFiles = [...files, nextFile].sort((a, b) => a.path.localeCompare(b.path));
    setFiles(nextFiles);
    void syncWorkspaceToServer(nextFiles, 'save');
    const topDir = normalized.includes('/') ? normalized.split('/')[0] : '';
    if (topDir) setExpandedDirs((prev) => ({ ...prev, [topDir]: true }));
    setSelectedPath(normalized);
    setNewPathInput('');
    setTreeError(null);
  };

  const handleDeleteFile = (pathToRemove: string) => {
    if (files.length <= 1) {
      setTreeError('Workspace requires at least one file.');
      return;
    }
    const next = files.filter((f) => f.path !== pathToRemove);
    setFiles(next);
    void syncWorkspaceToServer(next, 'save');
    if (selectedPath === pathToRemove) setSelectedPath(next[0]?.path ?? '');
    setTreeError(null);
  };

  const toggleAccepted = (filePath: string) => {
    setAcceptedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const handleRunWorkspaceSast = () => {
    const findings = files.flatMap((file) =>
      runDeterministicSastScan(
        file.content,
        file.path,
        file.language === 'dockerfile'
          ? 'dockerfile'
          : file.language === 'python'
          ? 'python'
          : file.language === 'yaml'
          ? 'yaml'
          : 'auto'
      )
    );
    setSastFindings(findings);
  };

  const handleExportWorkspace = async () => {
    const body = JSON.stringify({ files, revisions }, null, 2);
    const digest = await sha256Hex(body);
    const bundle = JSON.stringify({ sha256: digest, exportedAt: new Date().toISOString(), files, revisions }, null, 2);
    const blob = new Blob([bundle], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `canvas-workspace-r${revisions[0]?.revision ?? 1}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderTree = (nodes: FileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.kind === 'dir') {
        const isOpen = expandedDirs[node.path] !== false;
        return (
          <div key={`dir-${node.path}`}>
            <button
              type="button"
              onClick={() => setExpandedDirs((prev) => ({ ...prev, [node.path]: !isOpen }))}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-[#CBD5E1] hover:bg-[#181F2C]"
            >
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              )}
              {isOpen ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#7DD3FC]" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[#7DD3FC]" />
              )}
              <span className="truncate font-mono">{node.name}</span>
            </button>
            {isOpen && <div>{renderTree(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isSelected = activeFile?.path === node.path;
      const patchAction = modifiedInPlan.get(node.path);
      return (
        <div
          key={`file-${node.path}`}
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
          className={`flex items-center justify-between gap-1 rounded pr-1.5 text-xs ${
            isSelected ? 'bg-[#38BDF8]/15 text-[#F8FAFC]' : 'text-[#94A3B8] hover:bg-[#181F2C] hover:text-[#E2E8F0]'
          }`}
        >
          <button
            type="button"
            onClick={() => setSelectedPath(node.path)}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left"
          >
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
            <span className="truncate font-mono">{node.name}</span>
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {patchAction && (
              <span
                className={`font-mono text-[10px] font-semibold uppercase ${
                  patchAction === 'create'
                    ? 'text-[#4ADE80]'
                    : patchAction === 'delete'
                    ? 'text-[#F87171]'
                    : 'text-[#FBBF24]'
                }`}
              >
                {patchAction === 'create' ? 'A' : patchAction === 'delete' ? 'D' : 'M'}
              </span>
            )}
            <button
              type="button"
              aria-label={`Delete ${node.path}`}
              onClick={() => handleDeleteFile(node.path)}
              className="rounded p-0.5 text-[#64748B] hover:text-[#FCA5A5]"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
      );
    });

  return (
    <div className="flex flex-col gap-5">
      {/* Multi-file agent diff toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            aria-label="Multi-file agent diff instruction"
            placeholder="Ask agent to modify multiple workspace files simultaneously (or run an offline multi-file patch below)…"
            className="min-h-[40px] flex-1 rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
          <button
            type="button"
            disabled={generating || !instruction.trim()}
            onClick={() => void handleRequestAiMultiDiff()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>{generating ? 'Diffing Files…' : 'Multi-File AI Diff'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#64748B]">Offline multi-file patches:</span>
            {OFFLINE_MULTI_FILE_PATCHES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => handleOfflinePatch(tpl)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50 hover:text-[#F8FAFC]"
              >
                <GitCompare className="h-3 w-3 text-[#38BDF8]" />
                <span>{tpl.label}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleRunWorkspaceSast}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#38BDF8]/40 bg-[#0B0E14] px-2.5 py-1.5 text-xs font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/10"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>Run SAST Audit</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportWorkspace()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export (.json)</span>
            </button>
            <button
              type="button"
              onClick={() => void syncWorkspaceToServer(files, 'reset')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Seed</span>
            </button>
            <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
              Rev {revisions[0]?.revision} · {files.length} files ·{' '}
              <span className={syncStatus === 'error' ? 'text-[#F87171]' : syncStatus === 'saving' ? 'text-[#FCD34D]' : 'text-[#4ADE80]'}>
                {syncStatus}
              </span>
            </span>
          </div>
        </div>

        {sastFindings !== null && (
          <div
            className={`rounded-md border p-3 text-xs ${
              sastFindings.length === 0
                ? 'border-[#16A34A]/40 bg-[#16A34A]/10 text-[#86EFAC]'
                : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FDE68A]'
            }`}
          >
            {sastFindings.length === 0 ? (
              <span>Workspace SAST Audit passed across all {files.length} files (0 findings — non-root user and safe sinks verified).</span>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="font-semibold">
                  Workspace SAST Audit detected {sastFindings.length} finding(s):
                </div>
                {sastFindings.map((f) => (
                  <div key={`${f.id}-${f.filePath}`} className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedPath(f.filePath)}
                      className="text-left underline-offset-2 hover:underline"
                    >
                      [{f.severity.toUpperCase()}] {f.ruleId} · {f.filePath}:{f.lineNumber ?? 1} — {f.title}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Multi-File Diff Patch Viewer */}
      {pendingPlan && (
        <section className="flex flex-col gap-3 rounded-lg border border-[#38BDF8]/45 bg-[#121721] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(148,163,184,0.12)] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Staged Multi-File Patch Plan ({pendingPlan.patches.length} files)
              </h2>
              <p className="mt-0.5 text-xs text-[#7DD3FC]">{pendingPlan.summary}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingPlan(null);
                  setAcceptedPaths(new Set());
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-[rgba(148,163,184,0.2)] px-3 text-xs text-[#CBD5E1] hover:bg-[#181F2C]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Discard All
              </button>
              <button
                type="button"
                disabled={acceptedPaths.size === 0}
                onClick={() => void handleApplySelected()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md bg-[#16A34A] px-3 text-xs font-semibold text-[#F8FAFC] hover:bg-[#15803D] disabled:opacity-45"
              >
                <Check className="h-3.5 w-3.5" />
                Apply Selected ({acceptedPaths.size})
              </button>
            </div>
          </div>

          <div className="divide-y divide-[rgba(148,163,184,0.1)] rounded-md border border-[rgba(148,163,184,0.14)] bg-[#0B0E14]">
            {pendingPlan.patches.map((patch) => {
              const checked = acceptedPaths.has(patch.filePath);
              const isOpen = expandedPatches[patch.filePath] !== false;
              return (
                <div key={patch.filePath}>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAccepted(patch.filePath)}
                        aria-label={`Include patch for ${patch.filePath}`}
                        className="accent-[#38BDF8]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPatches((prev) => ({ ...prev, [patch.filePath]: !isOpen }))
                        }
                        className="flex items-center gap-1.5 font-mono text-[#F8FAFC] hover:underline"
                      >
                        <span
                          className={`text-[10px] font-semibold uppercase ${
                            patch.action === 'create'
                              ? 'text-[#4ADE80]'
                              : patch.action === 'delete'
                              ? 'text-[#F87171]'
                              : 'text-[#FBBF24]'
                          }`}
                        >
                          [{patch.action}]
                        </span>
                        <span className="truncate">{patch.filePath}</span>
                      </button>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                      <span className="text-[#86EFAC]">+{patch.addedLines}</span>
                      <span className="text-[#FCA5A5]">-{patch.removedLines}</span>
                    </div>
                  </div>
                  {isOpen && patch.hunk && (
                    <pre className="max-h-48 overflow-auto border-t border-[rgba(148,163,184,0.08)] bg-[#090C12] p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                      <div className="mb-1 text-[#64748B]">{patch.hunk.hunkHeader}</div>
                      {patch.hunk.oldLines.map((line, i) => (
                        <div key={`o-${i}`} className="bg-[#DC2626]/15 px-2 text-[#FCA5A5]">
                          - {line}
                        </div>
                      ))}
                      {patch.hunk.newLines.map((line, i) => (
                        <div key={`n-${i}`} className="bg-[#16A34A]/15 px-2 text-[#86EFAC]">
                          + {line}
                        </div>
                      ))}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {isMobileLayout && (
        <div className="flex items-center gap-1 rounded-md bg-[#121721] p-1">
          {(['tree', 'editor', 'preview'] as const).map((pane) => (
            <button
              key={pane}
              type="button"
              onClick={() => setMobilePane(pane)}
              className={`flex-1 rounded px-3 py-1.5 text-xs font-medium capitalize ${
                mobilePane === pane ? 'bg-[#38BDF8]/15 text-[#7DD3FC]' : 'text-[#94A3B8]'
              }`}
            >
              {pane}
            </button>
          ))}
        </div>
      )}

      {/* 3-Pane Workspace: File Tree Explorer | Source Editor | Sandboxed Live Preview */}
      <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-12">
        {(!isMobileLayout || mobilePane === 'tree') && (
          <aside className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:col-span-3">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-3.5 py-2.5 text-xs">
              <span className="font-medium text-[#CBD5E1]">File Explorer</span>
              <span className="font-mono text-[11px] tabular-nums text-[#64748B]">{files.length} files</span>
            </div>
            <div className="flex-1 overflow-y-auto p-2">{renderTree(tree)}</div>
            <div className="border-t border-[rgba(148,163,184,0.14)] p-2.5">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newPathInput}
                  onChange={(e) => setNewPathInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddFile();
                  }}
                  placeholder="src/helper.js"
                  aria-label="New workspace file path"
                  className="min-h-[34px] min-w-0 flex-1 rounded border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2.5 font-mono text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddFile}
                  aria-label="Add workspace file"
                  className="inline-flex min-h-[34px] items-center justify-center rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
              {treeError && <p className="mt-1.5 text-[11px] text-[#FCA5A5]">{treeError}</p>}
            </div>
          </aside>
        )}

        {(!isMobileLayout || mobilePane === 'editor') && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:col-span-4">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-3.5 py-2.5 text-xs">
              <span className="truncate font-mono font-medium text-[#CBD5E1]">
                {activeFile?.path ?? 'No file'}
              </span>
              <span className="font-mono text-[11px] text-[#64748B]">{activeFile?.language}</span>
            </div>
            <label htmlFor="workspace-file-editor" className="sr-only">
              Active workspace file source
            </label>
            <textarea
              id="workspace-file-editor"
              value={activeFile?.content ?? ''}
              onChange={(e) => {
                if (!activeFile) return;
                const val = e.target.value;
                const nextFiles = files.map((f) => (f.path === activeFile.path ? { ...f, content: val } : f));
                setFiles(nextFiles);
                scheduleEditorSave(nextFiles);
              }}
              spellCheck={false}
              className="min-h-[380px] flex-1 resize-none bg-[#0B0E14] p-3.5 font-mono text-xs leading-relaxed text-[#E2E8F0] focus:outline-none"
            />
          </div>
        )}

        {(!isMobileLayout || mobilePane === 'preview') && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:col-span-5">
            <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-3.5 py-2.5 text-xs">
              <span className="font-medium text-[#CBD5E1]">
                Sandboxed Preview ({previewHtmlFile?.path ?? 'source'})
              </span>
              <span className="font-mono text-[11px] text-[#64748B]">opaque-origin iframe</span>
            </div>
            {previewHtmlFile ? (
              <iframe
                title={`Sandboxed preview of ${previewHtmlFile.path}`}
                sandbox="allow-scripts"
                srcDoc={previewHtmlFile.content}
                className="min-h-[380px] w-full flex-1 bg-[#0B0E14]"
              />
            ) : (
              <pre className="min-h-[380px] flex-1 overflow-auto whitespace-pre-wrap bg-[#0B0E14] p-4 font-mono text-xs text-[#CBD5E1]">
                {activeFile?.content ?? ''}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Multi-file Revision History */}
      <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <table className="w-full min-w-[540px] text-left text-xs">
          <thead>
            <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
              <th className="px-4 py-2 font-medium">Rev</th>
              <th className="px-4 py-2 font-medium">Summary</th>
              <th className="px-4 py-2 font-medium">Files</th>
              <th className="px-4 py-2 font-medium">SHA-256</th>
              <th className="px-4 py-2 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {revisions.map((rev, idx) => (
              <tr key={rev.revision} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                <td className="px-4 py-2 font-mono tabular-nums text-[#F8FAFC]">r{rev.revision}</td>
                <td className="px-4 py-2 text-[#CBD5E1]">{rev.summary}</td>
                <td className="px-4 py-2 font-mono tabular-nums text-[#94A3B8]">{rev.fileCount}</td>
                <td className="px-4 py-2 font-mono text-[#64748B]">{rev.sha256.slice(0, 14)}…</td>
                <td className="px-4 py-2 text-right">
                  {idx === 0 ? (
                    <span className="text-[#7DD3FC]">Active</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const restored = rev.files.map((f) => ({ ...f }));
                        setFiles(restored);
                        setSelectedPath(restored[0]?.path ?? '');
                        void syncWorkspaceToServer(restored, 'save');
                      }}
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
    </div>
  );
}
