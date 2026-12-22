/**
 * Multi-File Canvas Workspace Tree Builder & Unified Diff Patch Planner.
 * Enables agents to propose coordinated edits across multiple workspace files simultaneously
 * with per-file approval checkboxes and atomic SHA-256 revision commits.
 */

import { buildUnifiedDiffHunk } from './diffPatcher.ts';
import type { DiffHunk } from './contracts.ts';
import { validateSandboxPath } from './sandboxContracts.ts';

export interface WorkspaceFile {
  path: string;
  content: string;
  language: 'html' | 'css' | 'javascript' | 'dockerfile' | 'markdown' | 'json' | 'yaml' | 'python';
}

export interface FileTreeNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  children: FileTreeNode[];
  language?: WorkspaceFile['language'];
}

export interface MultiFilePatch {
  filePath: string;
  action: 'modify' | 'create' | 'delete';
  oldContent: string;
  newContent: string;
  addedLines: number;
  removedLines: number;
  hunk: DiffHunk | null;
}

export interface MultiFilePatchPlan {
  id: string;
  summary: string;
  source: 'ai' | 'offline_template';
  patches: MultiFilePatch[];
  createdAt: string;
}

export function inferWorkspaceLanguage(filePath: string): WorkspaceFile['language'] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.html')) return 'html';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('dockerfile') || lower.endsWith('.dockerfile')) return 'dockerfile';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.py')) return 'python';
  return 'markdown';
}

/**
 * Converts flat relative workspace file paths into a sorted nested directory tree.
 */
export function buildFileTree(files: WorkspaceFile[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];

  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let level = root;
    let accum = '';

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      accum = accum ? `${accum}/${part}` : part;
      const isLeaf = i === parts.length - 1;
      let existing = level.find((n) => n.name === part && n.kind === (isLeaf ? 'file' : 'dir'));
      if (!existing) {
        existing = {
          name: part,
          path: accum,
          kind: isLeaf ? 'file' : 'dir',
          children: [],
          language: isLeaf ? file.language : undefined,
        };
        level.push(existing);
      }
      level = existing.children;
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] =>
    nodes
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((n) => ({ ...n, children: sortNodes(n.children) }));

  return sortNodes(root);
}

const WORKSPACE_ALLOWED_EXTENSIONS = [
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.py',
  '.json',
  '.txt',
  '.md',
  '.yml',
  '.yaml',
  '.dockerfile',
];

/**
 * Validates a relative Canvas workspace file path strictly preventing path traversal,
 * absolute paths, backslashes, null bytes, and disallowed extensions, while allowing
 * web/config workspace assets and extensionless `Dockerfile`.
 */
export function validateWorkspacePath(
  rawPath: string
): { ok: true; normalized: string } | { ok: false; error: string } {
  const pathCheck = validateSandboxPath(rawPath);
  if (pathCheck.ok) return pathCheck;

  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, error: 'File path cannot be empty.' };
  }
  const trimmed = rawPath.trim();
  if (trimmed.length > 160) {
    return { ok: false, error: 'File path exceeds maximum length (160 characters).' };
  }
  if (/[\\\0]/.test(trimmed)) {
    return { ok: false, error: `Invalid character in workspace path "${trimmed}".` };
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, error: `Absolute paths are not permitted: "${trimmed}".` };
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, error: `Invalid path segment in "${trimmed}".` };
    }
    if (!/^[A-Za-z0-9._-]+$/.test(seg)) {
      return { ok: false, error: `Unsupported characters in path segment "${seg}".` };
    }
  }
  const lower = trimmed.toLowerCase();
  const baseLower = segments[segments.length - 1].toLowerCase();
  if (
    baseLower === 'dockerfile' ||
    WORKSPACE_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))
  ) {
    return { ok: true, normalized: segments.join('/') };
  }

  return { ok: false, error: `Unsupported workspace extension in "${trimmed}".` };
}

/**
 * Computes exact per-file unified diff hunks and line deltas for coordinated multi-file edits.
 */
export function buildMultiFilePatchPlan(
  currentFiles: WorkspaceFile[],
  proposedChanges: Array<{ path: string; action: 'modify' | 'create' | 'delete'; content?: string }>,
  summary: string,
  source: 'ai' | 'offline_template' = 'ai'
): { ok: true; plan: MultiFilePatchPlan } | { ok: false; error: string } {
  const currentMap = new Map(currentFiles.map((f) => [f.path, f]));
  const patches: MultiFilePatch[] = [];

  for (const change of proposedChanges) {
    const pathCheck = validateWorkspacePath(change.path);
    if (!pathCheck.ok) {
      return { ok: false, error: `Rejected unsafe workspace path: ${pathCheck.error}` };
    }
    const normalizedPath = pathCheck.normalized;
    const existing = currentMap.get(normalizedPath);

    if (change.action === 'delete') {
      if (!existing) continue;
      const oldLines = existing.content.split('\n');
      patches.push({
        filePath: normalizedPath,
        action: 'delete',
        oldContent: existing.content,
        newContent: '',
        addedLines: 0,
        removedLines: oldLines.length,
        hunk: {
          hunkHeader: `@@ -1,${oldLines.length} +0,0 @@`,
          startLineOld: 1,
          oldLines,
          newLines: [],
          description: `Delete ${normalizedPath}`,
        },
      });
      continue;
    }

    const newContent = typeof change.content === 'string' ? change.content : '';
    const oldContent = existing?.content ?? '';
    if (existing && oldContent === newContent) continue;

    const action: 'modify' | 'create' = existing ? 'modify' : 'create';
    const hunk = buildUnifiedDiffHunk(oldContent, newContent, summary);
    const addedLines = hunk ? hunk.newLines.length : action === 'create' ? newContent.split('\n').length : 0;
    const removedLines = hunk ? hunk.oldLines.length : 0;

    patches.push({
      filePath: normalizedPath,
      action,
      oldContent,
      newContent,
      addedLines,
      removedLines,
      hunk:
        hunk ??
        (action === 'create'
          ? {
              hunkHeader: `@@ -0,0 +1,${newContent.split('\n').length} @@`,
              startLineOld: 1,
              oldLines: [],
              newLines: newContent.split('\n'),
              description: `Create ${normalizedPath}`,
            }
          : null),
    });
  }

  if (patches.length === 0) {
    return { ok: false, error: 'Proposed multi-file changes produced no differences.' };
  }

  return {
    ok: true,
    plan: {
      id: `patch-${Date.now()}`,
      summary,
      source,
      patches,
      createdAt: new Date().toISOString(),
    },
  };
}

/**
 * Atomically applies only the user-selected file patches from a MultiFilePatchPlan.
 */
export function applyMultiFilePatchPlan(
  currentFiles: WorkspaceFile[],
  plan: MultiFilePatchPlan,
  acceptedPaths: Set<string>
): WorkspaceFile[] {
  const fileMap = new Map(currentFiles.map((f) => [f.path, { ...f }]));

  for (const patch of plan.patches) {
    if (!acceptedPaths.has(patch.filePath)) continue;
    if (patch.action === 'delete') {
      fileMap.delete(patch.filePath);
    } else {
      fileMap.set(patch.filePath, {
        path: patch.filePath,
        content: patch.newContent,
        language: inferWorkspaceLanguage(patch.filePath),
      });
    }
  }

  return Array.from(fileMap.values()).sort((a, b) => a.path.localeCompare(b.path));
}

export const SEED_CANVAS_WORKSPACE: WorkspaceFile[] = [
  {
    path: 'index.html',
    language: 'html',
    content: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Frontier Hybrid Mesh Card</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0B0E14; color: #F8FAFC; padding: 20px; }
    .card { border: 1px solid rgba(148,163,184,0.2); background: #121721; border-radius: 10px; padding: 18px; }
    .title { font-size: 16px; font-weight: 600; margin: 0 0 6px; }
    .meta { font-size: 12px; color: #94A3B8; margin: 0 0 14px; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; font-size: 12px; }
    .stat { background: #0B0E14; border-radius: 6px; padding: 10px; border: 1px solid rgba(56,189,248,0.2); }
    .label { color: #64748B; font-size: 11px; }
    .val { color: #7DD3FC; font-family: monospace; font-size: 13px; margin-top: 2px; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Hybrid Control Plane Status</h1>
    <p class="meta">Mutual bearer auth + circuit breaker fallback.</p>
    <div class="grid">
      <div class="stat"><div class="label">Primary Inference</div><div class="val">gemini-helium</div></div>
      <div class="stat"><div class="label">Tailscale GPU Worker</div><div class="val">100.64.0.42:8000</div></div>
      <div class="stat"><div class="label">Sandbox Mode</div><div class="val">opaque-origin</div></div>
      <div class="stat"><div class="label">Breaker Threshold</div><div class="val">3 failures → open</div></div>
    </div>
  </div>
</body>
</html>`,
  },
  {
    path: 'styles/theme.css',
    language: 'css',
    content: `:root {
  --bg-canvas: #0B0E14;
  --bg-surface: #121721;
  --accent-sky: #38BDF8;
  --text-primary: #F8FAFC;
  --text-muted: #94A3B8;
}`,
  },
  {
    path: 'src/circuit.js',
    language: 'javascript',
    content: `export function nextBreakerState(failures, threshold = 3) {
  if (failures >= threshold) return 'open';
  if (failures > 0) return 'half_open';
  return 'closed';
}`,
  },
  {
    path: 'infra/Dockerfile',
    language: 'dockerfile',
    content: `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]`,
  },
  {
    path: 'docs/architecture.md',
    language: 'markdown',
    content: `# Frontier Hybrid Split Architecture

- Control Plane: VPS running Gateway, Qdrant, LightRAG, and Defensive Audit Pod.
- GPU Worker: Optional Tailscale peer serving large open-weight inference.
- Fallback: Circuit breaker opens after 3 failures and routes to local quantized CPU.`,
  },
];

export const OFFLINE_MULTI_FILE_PATCHES: Array<{
  label: string;
  summary: string;
  generate: (files: WorkspaceFile[]) => Array<{ path: string; action: 'modify' | 'create'; content: string }>;
}> = [
  {
    label: 'Harden Dockerfile + Docs + Policy Banner',
    summary: 'Pinned non-root Dockerfile user, documented Tailscale ACLs, and added zero-egress notice banner to index.html',
    generate: (files) => {
      const html = files.find((f) => f.path === 'index.html')?.content ?? '';
      const docker = files.find((f) => f.path === 'infra/Dockerfile')?.content ?? '';
      const docs = files.find((f) => f.path === 'docs/architecture.md')?.content ?? '';

      return [
        {
          path: 'index.html',
          action: 'modify',
          content: html.includes('zero-egress-banner')
            ? html
            : html.replace(
                '</body>',
                `  <div id="zero-egress-banner" style="margin-top:12px;padding:10px 12px;border:1px solid rgba(22,163,74,0.45);background:rgba(22,163,74,0.08);border-radius:8px;font-size:12px;color:#BBF7D0;">Zero-egress verified · non-root image + Tailscale one-way ACL enforced</div>\n</body>`
              ),
        },
        {
          path: 'infra/Dockerfile',
          action: 'modify',
          content: docker.includes('USER appuser')
            ? docker
            : docker.replace(
                'COPY . .',
                'RUN adduser --disabled-password --gecos "" appuser\nCOPY --chown=appuser:appuser . .\nUSER appuser'
              ),
        },
        {
          path: 'docs/architecture.md',
          action: 'modify',
          content: docs.includes('Zero-Trust ACL')
            ? docs
            : `${docs}\n\n## Zero-Trust ACL & Container Hardening\n- Non-root \`USER appuser\` enforced in \`infra/Dockerfile\`.\n- Tailscale ACL restricts initiation strictly from \`tag:vps-control\` to \`tag:gpu-worker\`.`,
        },
      ];
    },
  },
  {
    label: 'Add Circuit Breaker Metrics + Config',
    summary: 'Added Prometheus counter helper in src/circuit.js and created config/security-policy.json',
    generate: (files) => {
      const circuit = files.find((f) => f.path === 'src/circuit.js')?.content ?? '';
      return [
        {
          path: 'src/circuit.js',
          action: 'modify',
          content: circuit.includes('formatBreakerMetric')
            ? circuit
            : `${circuit}\n\nexport function formatBreakerMetric(worker, state) {\n  const val = state === 'open' ? 2 : state === 'half_open' ? 1 : 0;\n  return \`fss_breaker_state{worker="\${worker}"} \${val}\`;\n}`,
        },
        {
          path: 'config/security-policy.json',
          action: 'create',
          content: JSON.stringify(
            {
              networkScope: 'allowlist',
              egressDefault: 'deny',
              allowedDocsHosts: ['docs.tailscale.com', 'owasp.org', 'osv.dev'],
              requireNonRootContainers: true,
            },
            null,
            2
          ),
        },
      ];
    },
  },
];
