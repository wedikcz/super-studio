import { useState, useMemo } from 'react';
import { Copy, Check, Download, FileCode2 } from 'lucide-react';
import type { BlueprintPhase } from '../lib/contracts';
import { BLUEPRINT_FILES } from '../lib/blueprints';

export function FilesView() {
  const [phaseFilter, setPhaseFilter] = useState<'all' | BlueprintPhase>('all');
  const [query, setQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState<string>(BLUEPRINT_FILES[0].path);
  const [copied, setCopied] = useState(false);

  const visibleFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return BLUEPRINT_FILES.filter((f) => (phaseFilter === 'all' ? true : f.phase === phaseFilter))
      .filter((f) => !q || f.path.toLowerCase().includes(q) || f.summary.toLowerCase().includes(q))
      .sort((a, b) => (a.phase !== b.phase ? a.phase - b.phase : a.path.localeCompare(b.path)));
  }, [phaseFilter, query]);

  const activeFile = useMemo(
    () => visibleFiles.find((f) => f.path === selectedPath) ?? visibleFiles[0] ?? BLUEPRINT_FILES[0],
    [visibleFiles, selectedPath]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.path.split('/').pop() || 'file.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportBundle = () => {
    const bundle = {
      project: 'frontier-super-studio',
      exportedAt: new Date().toISOString(),
      fileCount: BLUEPRINT_FILES.length,
      files: BLUEPRINT_FILES.map(({ path, phase, language, summary, content }) => ({
        path,
        phase,
        language,
        summary,
        content,
      })),
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'frontier-super-studio-bundle.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadOpenApi = async () => {
    try {
      const resp = await fetch('/api/openapi.json');
      const specText = await resp.text();
      const blob = new Blob([specText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'frontier-super-studio-openapi.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-3xl">
            Phase 2–6 Blueprint Repository
          </h1>
          <p className="mt-1.5 max-w-3xl text-sm text-[#94A3B8]">
            Browse, copy, and download self-hosted infrastructure configs, circuit breakers, defensive SAST scanners, ComfyUI workflow graphs, and verification suites.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs tabular-nums text-[#94A3B8]">{BLUEPRINT_FILES.length} files · zero placeholders</span>
          <button
            type="button"
            onClick={() => void handleDownloadOpenApi()}
            className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-md border border-[#38BDF8]/40 bg-[#121721] px-3 text-xs font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/10"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Live OpenAPI 3.1 (.json)</span>
          </button>
          <button
            type="button"
            onClick={handleExportBundle}
            className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-md border border-[rgba(148,163,184,0.22)] bg-[#121721] px-3 text-xs font-medium text-[#E2E8F0] hover:border-[#38BDF8]/50"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Bundle (.json)</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-md bg-[#121721] p-1">
          {(['all', 2, 3, 4, 5, 6] as const).map((p) => (
            <button
              key={String(p)}
              type="button"
              onClick={() => setPhaseFilter(p)}
              className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${
                phaseFilter === p ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {p === 'all' ? 'All Phases' : `Phase ${p}`}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search files or descriptions…"
          aria-label="Search blueprint files"
          className="min-h-[38px] w-full rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none sm:w-72"
        />
      </div>

      {/* Tree + Code Viewer */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <nav
          aria-label="Blueprint files"
          className="flex max-h-[640px] flex-col gap-1 overflow-y-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-2 lg:col-span-4"
        >
          {visibleFiles.length === 0 ? (
            <div className="p-4 text-center text-xs text-[#94A3B8]">No files match your filter.</div>
          ) : (
            visibleFiles.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => {
                  setSelectedPath(file.path);
                  setCopied(false);
                }}
                className={`flex flex-col items-start rounded-md px-3 py-2.5 text-left ${
                  activeFile.path === file.path
                    ? 'bg-[#38BDF8]/12 text-[#F8FAFC]'
                    : 'text-[#CBD5E1] hover:bg-[#181F2C]'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 font-mono text-xs font-medium">
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                    <span className="truncate">{file.path}</span>
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[#64748B]">P{file.phase}</span>
                </div>
                <span className="mt-1 line-clamp-2 text-[11px] leading-snug text-[#94A3B8]">{file.summary}</span>
              </button>
            ))
          )}
        </nav>

        <section className="flex max-h-[640px] flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:sticky lg:top-20 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(148,163,184,0.14)] px-4 py-3">
            <div className="min-w-0">
              <div className="truncate font-mono text-xs font-semibold text-[#F8FAFC]">{activeFile.path}</div>
              <div className="mt-0.5 text-[11px] text-[#94A3B8]">
                Phase {activeFile.phase} · {activeFile.language} · {activeFile.summary}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[rgba(148,163,184,0.2)] px-3 py-1 text-xs text-[#E2E8F0] hover:bg-[#181F2C]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#16A34A]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded bg-[#38BDF8] px-3 py-1 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download</span>
              </button>
            </div>
          </div>
          <pre className="max-h-[560px] flex-1 overflow-auto bg-[#0B0E14] p-4 font-mono text-xs leading-relaxed text-[#CBD5E1]">
            {activeFile.content}
          </pre>
        </section>
      </div>
    </div>
  );
}
