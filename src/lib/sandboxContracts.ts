/**
 * Shared contracts, strict path validation, bounded concurrency helper,
 * and multi-file Jest / Pytest preset suites for the Parallel Code Sandbox.
 */

export type SandboxRunner = 'jest' | 'pytest' | 'node_test';

export interface SandboxFile {
  path: string;
  content: string;
}

export interface SandboxRunRequest {
  runner: SandboxRunner;
  files: SandboxFile[];
  concurrency?: number;
  timeoutMs?: number;
  selectedTestFiles?: string[];
}

export interface SandboxSuiteResult {
  testFile: string;
  status: 'passed' | 'failed' | 'timeout' | 'error';
  exitCode: number | null;
  durationMs: number;
  passedCount: number;
  failedCount: number;
  stdout: string;
  stderr: string;
  runnerUsed: string;
}

export interface SandboxRunResult {
  ok: boolean;
  runnerRequested: SandboxRunner;
  runtimeBackend: string;
  parallelism: number;
  totalSuites: number;
  passedSuites: number;
  failedSuites: number;
  totalPassedTests: number;
  totalFailedTests: number;
  wallDurationMs: number;
  sumSuiteDurationMs: number;
  suites: SandboxSuiteResult[];
  isolatedEnv: boolean;
  warnings: string[];
}

export interface SandboxCapabilities {
  nodeVersion: string;
  pythonVersion: string | null;
  nativeJestAvailable: boolean;
  nativePytestAvailable: boolean;
  maxConcurrency: number;
  maxFiles: number;
  maxFileBytes: number;
  maxTimeoutMs: number;
  allowedExtensions: string[];
  isolationMode: string;
}

export const SANDBOX_LIMITS = {
  maxFiles: 16,
  maxFileBytes: 64 * 1024,
  maxTotalBytes: 256 * 1024,
  maxConcurrency: 4,
  minTimeoutMs: 1000,
  maxTimeoutMs: 10_000,
  defaultTimeoutMs: 5000,
  maxOutputBytes: 16 * 1024,
};

export const ALLOWED_SANDBOX_EXTENSIONS = ['.js', '.mjs', '.cjs', '.py', '.json', '.txt', '.md'];

/**
 * Validates a relative virtual sandbox path strictly preventing path traversal,
 * absolute paths, null bytes, and disallowed file extensions.
 */
export function validateSandboxPath(rawPath: string): { ok: true; normalized: string } | { ok: false; error: string } {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, error: 'File path cannot be empty.' };
  }
  const cleaned = rawPath.trim().replace(/\\/g, '/');
  if (cleaned.includes('\0')) {
    return { ok: false, error: `Invalid null byte in path "${cleaned}".` };
  }
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
    return { ok: false, error: `Absolute paths are not permitted: "${cleaned}".` };
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, error: `Invalid path segment in "${cleaned}".` };
    }
    if (!/^[A-Za-z0-9._-]+$/.test(seg)) {
      return { ok: false, error: `Unsupported characters in path segment "${seg}".` };
    }
  }
  const lower = cleaned.toLowerCase();
  if (!ALLOWED_SANDBOX_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: false, error: `Unsupported extension in "${cleaned}". Allowed: ${ALLOWED_SANDBOX_EXTENSIONS.join(', ')}` };
  }
  return { ok: true, normalized: segments.join('/') };
}

export function isTestFileForRunner(filePath: string, runner: SandboxRunner): boolean {
  const base = filePath.split('/').pop() ?? filePath;
  if (runner === 'pytest') {
    return base.endsWith('.py') && (base.startsWith('test_') || base.endsWith('_test.py'));
  }
  return (
    /\.(test|spec)\.(js|mjs|cjs)$/i.test(base)
  );
}

/**
 * Simple bounded-concurrency parallel executor returning results in original input order.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function next() {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

export interface SandboxPreset {
  id: string;
  label: string;
  runner: SandboxRunner;
  description: string;
  files: SandboxFile[];
}

export const SANDBOX_PRESETS: SandboxPreset[] = [
  {
    id: 'jest-multi-file',
    label: 'Jest Multi-File Suite (3 suites)',
    runner: 'jest',
    description: 'Parallel Jest-syntax test suites verifying circuit breaker math, policy checks, and rate-limit buckets.',
    files: [
      {
        path: 'src/math.js',
        content: `function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function estimateVramGb(paramsB, bitsPerWeight = 4.8) {
  return Number(((paramsB * bitsPerWeight) / 8 * 1.15).toFixed(2));
}
module.exports = { clamp, estimateVramGb };
`,
      },
      {
        path: 'src/policy.js',
        content: `function evaluateTier(action) {
  if (action === 'inspect' || action === 'wait') return 'T0';
  if (action === 'navigate') return 'T1';
  if (action === 'click' || action === 'fill') return 'T2';
  return 'T4';
}
function isSafeHost(host) {
  return !/^(localhost|127\\.|10\\.|192\\.168\\.|169\\.254\\.)/i.test(host);
}
module.exports = { evaluateTier, isSafeHost };
`,
      },
      {
        path: 'tests/math.test.js',
        content: `const { clamp, estimateVramGb } = require('../src/math.js');

describe('math utilities', () => {
  it('clamps out-of-range numbers cleanly', () => {
    expect(clamp(150, 0, 100)).toBe(100);
    expect(clamp(-5, 0, 100)).toBe(0);
    expect(clamp(42, 0, 100)).toBe(42);
  });

  it('estimates quantized VRAM headroom', () => {
    const vram = estimateVramGb(8, 4.85);
    expect(vram).toBeGreaterThan(4);
    expect(vram).toBeLessThan(8);
  });
});
`,
      },
      {
        path: 'tests/policy.test.js',
        content: `const { evaluateTier, isSafeHost } = require('../src/policy.js');

describe('zero-trust LAM policy', () => {
  test('classifies T0/T1/T2 tiers accurately', () => {
    expect(evaluateTier('inspect')).toBe('T0');
    expect(evaluateTier('navigate')).toBe('T1');
    expect(evaluateTier('click')).toBe('T2');
    expect(evaluateTier('unknown_op')).toBe('T4');
  });

  test('blocks private and metadata hosts', () => {
    expect(isSafeHost('docs.tailscale.com')).toBeTruthy();
    expect(isSafeHost('169.254.169.254')).toBeFalsy();
    expect(isSafeHost('127.0.0.1')).toBeFalsy();
  });
});
`,
      },
      {
        path: 'tests/concurrency.test.js',
        content: `describe('parallel suite verification', () => {
  it('handles async microtasks cleanly', async () => {
    const values = await Promise.all([Promise.resolve(1), Promise.resolve(2), Promise.resolve(3)]);
    expect(values).toEqual([1, 2, 3]);
  });

  it('validates error throws', () => {
    expect(() => { throw new Error('expected guard'); }).toThrow('expected guard');
  });
});
`,
      },
    ],
  },
  {
    id: 'pytest-multi-file',
    label: 'Pytest Multi-File Suite (3 suites)',
    runner: 'pytest',
    description: 'Parallel Python test suites covering circuit breakers, IOC defanging, and hardware tier selection.',
    files: [
      {
        path: 'app/breaker.py',
        content: `def next_state(current: str, failures: int, threshold: int = 3) -> str:
    if failures >= threshold:
        return "open"
    if current == "half_open" and failures == 0:
        return "closed"
    return current
`,
      },
      {
        path: 'app/ioc.py',
        content: `def defang_url(url: str) -> str:
    return url.replace("https://", "hxxps://").replace("http://", "hxxp://").replace(".", "[.]")
`,
      },
      {
        path: 'tests/test_breaker.py',
        content: `from app.breaker import next_state

def test_trips_open_after_threshold():
    assert next_state("closed", 3, 3) == "open"
    assert next_state("closed", 2, 3) == "closed"

def test_recovers_from_half_open():
    assert next_state("half_open", 0, 3) == "closed"
`,
      },
      {
        path: 'tests/test_ioc.py',
        content: `from app.ioc import defang_url

def test_defangs_https_url():
    assert defang_url("https://example.org/alert") == "hxxps://example[.]org/alert"

def test_defangs_http_url():
    out = defang_url("http://docs.tailscale.com")
    assert "hxxp://" in out and "[.]" in out
`,
      },
      {
        path: 'tests/test_metrics.py',
        content: `def test_token_budget_estimate():
    prompt = "Frontier Super-Studio defensive pipeline"
    approx_tokens = len(prompt) // 4
    assert approx_tokens >= 8

def test_zero_trust_defaults():
    allowed_scopes = {"offline", "allowlist"}
    assert "open_root" not in allowed_scopes
`,
      },
    ],
  },
];
