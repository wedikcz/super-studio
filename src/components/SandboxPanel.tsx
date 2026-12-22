import { useEffect, useMemo, useState } from 'react';
import {
  Play,
  Plus,
  Trash2,
  FileCode2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Clock,
  ChevronDown,
  ChevronRight,
  Cpu,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  SANDBOX_LIMITS,
  SANDBOX_PRESETS,
  isTestFileForRunner,
  validateSandboxPath,
  type SandboxCapabilities,
  type SandboxFile,
  type SandboxRunResult,
  type SandboxRunner,
  type SandboxSuiteResult,
} from '../lib/sandboxContracts';

export function SandboxPanel() {
  const defaultPreset = SANDBOX_PRESETS[0];
  const [capabilities, setCapabilities] = useState<SandboxCapabilities | null>(null);
  const [capError, setCapError] = useState<string | null>(null);

  const [runner, setRunner] = useState<SandboxRunner>(defaultPreset.runner);
  const [files, setFiles] = useState<SandboxFile[]>(() => defaultPreset.files.map((f) => ({ ...f })));
  const [selectedPath, setSelectedPath] = useState<string>(defaultPreset.files[2]?.path ?? defaultPreset.files[0].path);
  const [concurrency, setConcurrency] = useState<number>(3);
  const [timeoutMs, setTimeoutMs] = useState<number>(SANDBOX_LIMITS.defaultTimeoutMs);
  const [newFilePath, setNewFilePath] = useState<string>('');
  const [fileError, setFileError] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<SandboxRunResult | null>(null);
  const [expandedSuites, setExpandedSuites] = useState<Record<string, boolean>>({});
  const [fixing, setFixing] = useState(false);
  const [fixNotice, setFixNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/sandbox/capabilities')
      .then((res) => res.json())
      .then((data: { ok?: boolean; capabilities?: SandboxCapabilities }) => {
        if (!active) return;
        if (data.ok && data.capabilities) {
          setCapabilities(data.capabilities);
          setConcurrency((prev) => Math.min(prev, data.capabilities!.maxConcurrency));
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setCapError(err instanceof Error ? err.message : 'Unable to probe host sandbox capabilities.');
      });
    return () => {
      active = false;
    };
  }, []);

  const activeFile = useMemo(
    () => files.find((f) => f.path === selectedPath) ?? files[0] ?? null,
    [files, selectedPath]
  );

  const matchedTestFiles = useMemo(
    () => files.filter((f) => isTestFileForRunner(f.path, runner)).map((f) => f.path),
    [files, runner]
  );

  const loadPreset = (presetId: string) => {
    const preset = SANDBOX_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setRunner(preset.runner);
    const cloned = preset.files.map((f) => ({ ...f }));
    setFiles(cloned);
    const firstTest = cloned.find((f) => isTestFileForRunner(f.path, preset.runner));
    setSelectedPath(firstTest?.path ?? cloned[0]?.path ?? '');
    setResult(null);
    setRunError(null);
    setFileError(null);
    setExpandedSuites({});
  };

  const handleUpdateFileContent = (content: string) => {
    if (!activeFile) return;
    setFiles((prev) => prev.map((f) => (f.path === activeFile.path ? { ...f, content } : f)));
  };

  const handleAddFile = () => {
    const check = validateSandboxPath(newFilePath);
    if (!check.ok) {
      setFileError(check.error);
      return;
    }
    if (files.some((f) => f.path === check.normalized)) {
      setFileError(`File "${check.normalized}" already exists.`);
      return;
    }
    if (files.length >= SANDBOX_LIMITS.maxFiles) {
      setFileError(`Maximum ${SANDBOX_LIMITS.maxFiles} files allowed per workspace.`);
      return;
    }
    const starter = check.normalized.endsWith('.py')
      ? `def test_example():\n    assert 1 + 1 == 2\n`
      : `describe('new suite', () => {\n  it('passes baseline assertion', () => {\n    expect(2 + 2).toBe(4);\n  });\n});\n`;
    setFiles((prev) => [...prev, { path: check.normalized, content: starter }]);
    setSelectedPath(check.normalized);
    setNewFilePath('');
    setFileError(null);
  };

  const handleDeleteFile = (pathToRemove: string) => {
    if (files.length <= 1) {
      setFileError('Workspace requires at least one file.');
      return;
    }
    const next = files.filter((f) => f.path !== pathToRemove);
    setFiles(next);
    if (selectedPath === pathToRemove) {
      setSelectedPath(next[0]?.path ?? '');
    }
    setFileError(null);
  };

  const handleRunSuites = async () => {
    if (running) return;
    setRunning(true);
    setRunError(null);
    try {
      const resp = await fetch('/api/sandbox/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runner,
          files,
          concurrency,
          timeoutMs,
        }),
      });
      const data = (await resp.json()) as SandboxRunResult & { error?: string };
      if (!resp.ok || data.error) {
        setRunError(data.error || `Sandbox run rejected (${resp.status}).`);
        setResult(null);
        return;
      }
      setResult(data);
      const nextExpanded: Record<string, boolean> = {};
      for (const s of data.suites) {
        nextExpanded[s.testFile] = s.status !== 'passed';
      }
      if (data.suites.length > 0 && Object.values(nextExpanded).every((v) => !v)) {
        nextExpanded[data.suites[0].testFile] = true;
      }
      setExpandedSuites(nextExpanded);
    } catch (err: unknown) {
      setRunError(err instanceof Error ? err.message : 'Network error calling /api/sandbox/run.');
    } finally {
      setRunning(false);
    }
  };

  const toggleSuite = (testFile: string) => {
    setExpandedSuites((prev) => ({ ...prev, [testFile]: !prev[testFile] }));
  };

  const handleAutoFix = async () => {
    if (!result || result.ok || fixing) return;
    setFixing(true);
    setFixNotice(null);
    setRunError(null);
    try {
      const failingSuites = result.suites.filter((s) => s.status !== 'passed');
      const resp = await fetch('/api/sandbox/autofix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runner, files, failingSuites }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        summary?: string;
        patches?: SandboxFile[];
        error?: string;
      };
      if (!resp.ok || !data.patches) {
        setRunError(data.error || `Reflexion auto-fix failed (${resp.status}).`);
        return;
      }
      setFiles((prev) => {
        const next = [...prev];
        for (const patch of data.patches!) {
          const idx = next.findIndex((f) => f.path === patch.path);
          if (idx >= 0) next[idx] = { path: patch.path, content: patch.content };
          else next.push({ path: patch.path, content: patch.content });
        }
        return next;
      });
      if (data.patches[0]) setSelectedPath(data.patches[0].path);
      setFixNotice(
        `Reflexion patched ${data.patches.map((p) => p.path).join(', ')} — ${data.summary || 'ready to re-run.'}`
      );
    } catch (err: unknown) {
      setRunError(err instanceof Error ? err.message : 'Network error calling /api/sandbox/autofix.');
    } finally {
      setFixing(false);
    }
  };

  const maxConcurrency = capabilities?.maxConcurrency ?? SANDBOX_LIMITS.maxConcurrency;
  const speedup =
    result && result.wallDurationMs > 0
      ? (result.sumSuiteDurationMs / result.wallDurationMs).toFixed(2)
      : null;

  const renderStatusIcon = (status: SandboxSuiteResult['status']) => {
    if (status === 'passed') return <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ADE80]" />;
    if (status === 'timeout') return <Clock className="h-4 w-4 shrink-0 text-[#FBBF24]" />;
    return <XCircle className="h-4 w-4 shrink-0 text-[#F87171]" />;
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Capabilities & Runtime Notice */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
            <Cpu className="h-3.5 w-3.5 text-[#38BDF8]" />
            Node Runtime
          </div>
          <div className="mt-1 font-mono text-sm font-medium text-[#F8FAFC] tabular-nums">
            {capabilities?.nodeVersion ?? 'probing…'}
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8]">
            {capabilities?.nativeJestAvailable ? 'jest (native binary)' : 'node + jest-shim'}
          </div>
        </div>

        <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
            <Cpu className="h-3.5 w-3.5 text-[#38BDF8]" />
            Python Runtime
          </div>
          <div className="mt-1 font-mono text-sm font-medium text-[#F8FAFC] tabular-nums">
            {capabilities ? (capabilities.pythonVersion ?? 'unavailable') : 'probing…'}
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8]">
            {capabilities?.nativePytestAvailable ? 'pytest (native binary)' : 'python3 -I + pytest-shim'}
          </div>
        </div>

        <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#4ADE80]" />
            Sandbox Isolation
          </div>
          <div className="mt-1 font-mono text-xs font-medium text-[#F8FAFC]">
            mkdtemp · shell:false
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8]">
            Scrubbed env + preflight AST/regex block
          </div>
        </div>

        <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
            Worker Capacity
          </div>
          <div className="mt-1 font-mono text-sm font-medium text-[#F8FAFC] tabular-nums">
            {maxConcurrency} parallel workers
          </div>
          <div className="mt-0.5 text-[11px] text-[#94A3B8] tabular-nums">
            Max {SANDBOX_LIMITS.maxFiles} files · {SANDBOX_LIMITS.maxTimeoutMs / 1000}s timeout
          </div>
        </div>
      </div>

      {capError && (
        <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{capError}</span>
        </div>
      )}

      {/* Runner & Preset Controls */}
      <div className="flex flex-col gap-3 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[#94A3B8]">Preset:</span>
            {SANDBOX_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => loadPreset(preset.id)}
                className={`whitespace-nowrap rounded border px-3 py-1.5 text-xs font-medium transition-colors ${
                  runner === preset.runner
                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/10 text-[#7DD3FC]'
                    : 'border-[rgba(148,163,184,0.18)] bg-[#0B0E14] text-[#CBD5E1] hover:border-[#38BDF8]/40'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={running || matchedTestFiles.length === 0}
            onClick={() => void handleRunSuites()}
            className="inline-flex min-h-[38px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5 shrink-0" />
            <span>{running ? 'Running Suites…' : `Run Parallel Suites (${matchedTestFiles.length})`}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-[rgba(148,163,184,0.1)] pt-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs text-[#94A3B8]">
            <span>Test Runner</span>
            <select
              value={runner}
              onChange={(e) => setRunner(e.target.value as SandboxRunner)}
              className="min-h-[36px] rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2.5 text-xs text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            >
              <option value="jest">jest (JS / auto-fallback shim)</option>
              <option value="pytest">pytest (Python / auto-fallback shim)</option>
              <option value="node_test">node:test (built-in)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-[#94A3B8]">
            <span className="tabular-nums">Parallel Concurrency: {concurrency}</span>
            <input
              type="range"
              min={1}
              max={maxConcurrency}
              step={1}
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value))}
              className="mt-2 accent-[#38BDF8]"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-[#94A3B8]">
            <span>Per-Suite Timeout (ms)</span>
            <input
              type="number"
              min={SANDBOX_LIMITS.minTimeoutMs}
              max={SANDBOX_LIMITS.maxTimeoutMs}
              step={500}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              className="min-h-[36px] rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2.5 font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            />
          </label>
        </div>

        {runError && (
          <div className="flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{runError}</span>
          </div>
        )}
      </div>

      {/* Multi-file Explorer + Editor */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:col-span-4">
          <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-3.5 py-2.5">
            <span className="text-xs font-medium text-[#CBD5E1] tabular-nums">
              Workspace Files ({files.length}/{SANDBOX_LIMITS.maxFiles})
            </span>
            <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
              {matchedTestFiles.length} suites
            </span>
          </div>

          <ul className="flex-1 divide-y divide-[rgba(148,163,184,0.08)] overflow-y-auto">
            {files.map((f) => {
              const isTest = isTestFileForRunner(f.path, runner);
              const isActive = activeFile?.path === f.path;
              return (
                <li
                  key={f.path}
                  className={`flex items-center justify-between gap-2 px-3 py-2 text-xs transition-colors ${
                    isActive ? 'bg-[#181F2C] text-[#F8FAFC]' : 'text-[#94A3B8] hover:bg-[#181F2C]/50 hover:text-[#E2E8F0]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedPath(f.path)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${isTest ? 'text-[#38BDF8]' : 'text-[#64748B]'}`} />
                    <span className="truncate font-mono">{f.path}</span>
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isTest && <span className="font-mono text-[10px] uppercase text-[#7DD3FC]">test</span>}
                    <button
                      type="button"
                      onClick={() => handleDeleteFile(f.path)}
                      aria-label={`Remove ${f.path}`}
                      className="rounded p-1 text-[#64748B] hover:bg-[#DC2626]/15 hover:text-[#FCA5A5]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="border-t border-[rgba(148,163,184,0.14)] p-2.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddFile();
                }}
                placeholder={runner === 'pytest' ? 'tests/test_extra.py' : 'tests/extra.test.js'}
                className="min-h-[34px] min-w-0 flex-1 rounded border border-[rgba(148,163,184,0.18)] bg-[#0B0E14] px-2.5 font-mono text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddFile}
                aria-label="Add sandbox file"
                className="inline-flex min-h-[34px] items-center justify-center rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-2.5 text-xs text-[#CBD5E1] hover:border-[#38BDF8]/50 hover:text-[#F8FAFC]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            {fileError && <p className="mt-1.5 text-[11px] text-[#FCA5A5]">{fileError}</p>}
          </div>
        </div>

        <div className="flex flex-col overflow-hidden rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] lg:col-span-8">
          <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] px-4 py-2.5">
            <span className="font-mono text-xs font-medium text-[#CBD5E1]">
              {activeFile?.path ?? 'No file selected'}
            </span>
            <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
              {activeFile ? `${activeFile.content.length} chars` : ''}
            </span>
          </div>
          <label htmlFor="sandbox-file-editor" className="sr-only">
            Sandbox file editor
          </label>
          <textarea
            id="sandbox-file-editor"
            value={activeFile?.content ?? ''}
            onChange={(e) => handleUpdateFileContent(e.target.value)}
            spellCheck={false}
            className="min-h-[320px] flex-1 resize-none bg-[#0B0E14] p-4 font-mono text-xs leading-relaxed text-[#E2E8F0] focus:outline-none"
          />
        </div>
      </div>

      {/* Results View */}
      {result && (
        <section className="flex flex-col gap-4 rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(148,163,184,0.12)] pb-3">
            <div className="flex items-center gap-2.5">
              {result.ok ? (
                <CheckCircle2 className="h-5 w-5 text-[#4ADE80]" />
              ) : (
                <XCircle className="h-5 w-5 text-[#F87171]" />
              )}
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC] tabular-nums">
                  {result.passedSuites}/{result.totalSuites} suites passed · {result.totalPassedTests} tests passed
                  {result.totalFailedTests > 0 ? `, ${result.totalFailedTests} failed` : ''}
                </h2>
                <p className="font-mono text-[11px] text-[#94A3B8]">
                  Backend: {result.runtimeBackend} · Concurrency: {result.parallelism}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
              <div>
                <span className="text-[#64748B]">Wall time: </span>
                <span className="font-mono text-[#F8FAFC]">{result.wallDurationMs} ms</span>
              </div>
              <div>
                <span className="text-[#64748B]">Sum suite time: </span>
                <span className="font-mono text-[#CBD5E1]">{result.sumSuiteDurationMs} ms</span>
              </div>
              {speedup && (
                <div>
                  <span className="text-[#64748B]">Speedup: </span>
                  <span className="font-mono text-[#7DD3FC]">{speedup}×</span>
                </div>
              )}
              {!result.ok && (
                <button
                  type="button"
                  disabled={fixing}
                  onClick={() => void handleAutoFix()}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md bg-[#38BDF8] px-3 py-1 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{fixing ? 'Healing…' : 'AI Auto-Fix (Reflexion)'}</span>
                </button>
              )}
            </div>
          </div>

          {fixNotice && (
            <div className="rounded-md border border-[#16A34A]/40 bg-[#16A34A]/10 px-3 py-2 text-xs text-[#86EFAC]">
              {fixNotice}
            </div>
          )}

          {result.warnings.length > 0 && (
            <div className="rounded-md border border-[#D97706]/40 bg-[#D97706]/10 px-3 py-2 text-xs text-[#FDE68A]">
              {result.warnings.join(' ')}
            </div>
          )}

          <div className="divide-y divide-[rgba(148,163,184,0.1)] rounded-md border border-[rgba(148,163,184,0.14)] bg-[#0B0E14]">
            {result.suites.map((suite) => {
              const isOpen = Boolean(expandedSuites[suite.testFile]);
              return (
                <div key={suite.testFile}>
                  <button
                    type="button"
                    onClick={() => toggleSuite(suite.testFile)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs hover:bg-[#181F2C]/50"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                      )}
                      {renderStatusIcon(suite.status)}
                      <span className="truncate font-mono text-[#F8FAFC]">{suite.testFile}</span>
                    </div>
                    <div className="flex items-center gap-4 font-mono text-[11px] tabular-nums text-[#94A3B8]">
                      <span className="text-[#86EFAC]">{suite.passedCount} pass</span>
                      {suite.failedCount > 0 && <span className="text-[#FCA5A5]">{suite.failedCount} fail</span>}
                      <span>{suite.durationMs} ms</span>
                      <span className="uppercase">{suite.status}</span>
                    </div>
                  </button>
                  {isOpen && (
                    <div className="border-t border-[rgba(148,163,184,0.08)] bg-[#090C12] px-4 py-3 font-mono text-xs">
                      {suite.stdout && (
                        <pre className="whitespace-pre-wrap break-words text-[#CBD5E1]">{suite.stdout}</pre>
                      )}
                      {suite.stderr && (
                        <pre className="mt-2 whitespace-pre-wrap break-words text-[#FCA5A5]">{suite.stderr}</pre>
                      )}
                      {!suite.stdout && !suite.stderr && (
                        <span className="text-[#64748B]">No console output emitted.</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
