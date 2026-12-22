import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SANDBOX_LIMITS,
  ALLOWED_SANDBOX_EXTENSIONS,
  isTestFileForRunner,
  runWithConcurrency,
  validateSandboxPath,
  type SandboxCapabilities,
  type SandboxFile,
  type SandboxRunRequest,
  type SandboxRunResult,
  type SandboxRunner,
  type SandboxSuiteResult,
} from '../src/lib/sandboxContracts.ts';

function probeVersion(bin: string, args: string[]): string | null {
  try {
    return execFileSync(bin, args, { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

let cachedCaps: SandboxCapabilities | null = null;

export function getSandboxCapabilities(): SandboxCapabilities {
  if (cachedCaps) return cachedCaps;
  const pythonVersion = probeVersion('python3', ['--version']);
  const jestVersion = probeVersion('jest', ['--version']);
  const pytestVersion =
    probeVersion('pytest', ['--version']) || probeVersion('python3', ['-m', 'pytest', '--version']);
  const cpuCount = Math.max(1, os.cpus()?.length || 2);

  cachedCaps = {
    nodeVersion: process.version,
    pythonVersion,
    nativeJestAvailable: Boolean(jestVersion),
    nativePytestAvailable: Boolean(pytestVersion),
    maxConcurrency: Math.min(SANDBOX_LIMITS.maxConcurrency, cpuCount),
    maxFiles: SANDBOX_LIMITS.maxFiles,
    maxFileBytes: SANDBOX_LIMITS.maxFileBytes,
    maxTimeoutMs: SANDBOX_LIMITS.maxTimeoutMs,
    allowedExtensions: ALLOWED_SANDBOX_EXTENSIONS,
    isolationMode: 'ephemeral-mkdtemp + scrubbed-env + static-preflight + shell:false',
  };
  return cachedCaps;
}

const PREFLIGHT_BLOCK_RULES: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(child_process|node:child_process|worker_threads|node:worker_threads)\b/, reason: 'Process spawning modules are blocked inside the preview sandbox.' },
  { pattern: /\b(?:node:fs|fs\/promises)\b|require\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)|from\s+['"](?:node:)?fs(?:\/promises)?['"]/, reason: 'Direct filesystem module access is blocked inside the preview sandbox.' },
  { pattern: /\b(?:node:net|node:http|node:https|node:dgram)\b|require\(\s*['"](?:node:)?(?:net|http|https|dgram)['"]\s*\)|from\s+['"](?:node:)?(?:net|http|https|dgram)['"]/, reason: 'Outbound network modules are blocked inside the offline preview sandbox.' },
  { pattern: /\b(process\.env)\b/, reason: 'Direct process.env reads are blocked inside the preview sandbox.' },
  { pattern: /\bimport\s+subprocess\b|\bfrom\s+subprocess\s+import\b/, reason: 'Python subprocess module is blocked inside the preview sandbox.' },
  { pattern: /\bos\.(system|popen|exec\w*)\s*\(/, reason: 'OS shell execution calls are blocked inside the preview sandbox.' },
  { pattern: /\bimport\s+(socket|urllib|http\.client|requests)\b|\bfrom\s+(socket|urllib|requests)\s+import\b/, reason: 'Outbound network modules are blocked inside the offline preview sandbox.' },
  { pattern: /\b(fetch|XMLHttpRequest)\s*\(/, reason: 'Outbound network calls are blocked inside the offline preview sandbox.' },
];

function checkPreflightSafety(files: SandboxFile[]): string | null {
  for (const file of files) {
    for (const rule of PREFLIGHT_BLOCK_RULES) {
      if (rule.pattern.test(file.content)) {
        return `${file.path}: ${rule.reason}`;
      }
    }
  }
  return null;
}

const JEST_SHIM_CODE = `
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

const targetFile = process.argv[2];
const suites = [];
const tests = [];
let currentSuite = [];

global.describe = (name, fn) => {
  currentSuite.push(name);
  try { fn(); } finally { currentSuite.pop(); }
};
const registerTest = (name, fn) => {
  const fullName = [...currentSuite, name].join(' > ');
  tests.push({ name: fullName, fn });
};
global.it = registerTest;
global.test = registerTest;

const makeExpect = (actual, negated = false) => {
  const check = (cond, msg) => {
    const ok = negated ? !cond : cond;
    if (!ok) assert.fail((negated ? 'Expected NOT: ' : 'Expected: ') + msg);
  };
  const api = {
    toBe: (expected) => check(Object.is(actual, expected), String(actual) + ' === ' + String(expected)),
    toEqual: (expected) => {
      let equal = false;
      try { assert.deepStrictEqual(actual, expected); equal = true; } catch { equal = false; }
      check(equal, JSON.stringify(actual) + ' deepEqual ' + JSON.stringify(expected));
    },
    toBeTruthy: () => check(Boolean(actual), String(actual) + ' to be truthy'),
    toBeFalsy: () => check(!actual, String(actual) + ' to be falsy'),
    toBeGreaterThan: (n) => check(actual > n, String(actual) + ' > ' + String(n)),
    toBeLessThan: (n) => check(actual < n, String(actual) + ' < ' + String(n)),
    toContain: (item) => check(
      Array.isArray(actual) || typeof actual === 'string' ? actual.includes(item) : false,
      'collection to contain ' + String(item)
    ),
    toMatch: (re) => check(
      re instanceof RegExp ? re.test(String(actual)) : String(actual).includes(String(re)),
      String(actual) + ' to match ' + String(re)
    ),
    toThrow: (expected) => {
      let threw = false;
      let errMsg = '';
      try { actual(); } catch (e) { threw = true; errMsg = e && e.message ? e.message : String(e); }
      if (!expected) {
        check(threw, 'function to throw');
      } else {
        const matched = expected instanceof RegExp ? expected.test(errMsg) : errMsg.includes(String(expected));
        check(threw && matched, 'throw matching ' + String(expected) + ' (got: ' + errMsg + ')');
      }
    },
  };
  if (!negated) {
    api.not = makeExpect(actual, true);
  }
  return api;
};
global.expect = (actual) => makeExpect(actual, false);

(async () => {
  let passed = 0;
  let failed = 0;
  try {
    require(path.resolve(targetFile));
  } catch (err) {
    console.error('LOAD ERROR:', err && err.stack ? err.stack : String(err));
    console.log('__FSS_SUMMARY__:' + JSON.stringify({ passed: 0, failed: 1 }));
    process.exit(1);
  }

  for (const t of tests) {
    try {
      const res = t.fn();
      if (res && typeof res.then === 'function') await res;
      passed += 1;
      console.log('PASS ' + t.name);
    } catch (err) {
      failed += 1;
      console.error('FAIL ' + t.name + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  console.log('__FSS_SUMMARY__:' + JSON.stringify({ passed, failed }));
  process.exit(failed > 0 ? 1 : 0);
})();
`;

const PYTEST_SHIM_CODE = `
import importlib.util
import inspect
import json
import os
import sys
import traceback
import unittest

root = os.getcwd()
if root not in sys.path:
    sys.path.insert(0, root)

target = sys.argv[1]
passed = 0
failed = 0

try:
    spec = importlib.util.spec_from_file_location("fss_target_suite", target)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
except Exception:
    traceback.print_exc()
    print("__FSS_SUMMARY__:" + json.dumps({"passed": 0, "failed": 1}))
    sys.exit(1)

for name, obj in inspect.getmembers(mod, inspect.isfunction):
    if name.startswith("test_"):
        try:
            obj()
            passed += 1
            print(f"PASS {name}")
        except Exception as exc:
            failed += 1
            print(f"FAIL {name}: {exc}", file=sys.stderr)

loader = unittest.TestLoader()
suite = loader.loadTestsFromModule(mod)
if suite.countTestCases() > 0:
    res = unittest.TextTestRunner(stream=sys.stderr, verbosity=0).run(suite)
    passed += max(0, res.testsRun - len(res.failures) - len(res.errors))
    failed += len(res.failures) + len(res.errors)

print("__FSS_SUMMARY__:" + json.dumps({"passed": passed, "failed": failed}, separators=(",", ":")))
sys.exit(1 if failed > 0 else 0)
`;

function clipOutput(text: string): string {
  if (text.length <= SANDBOX_LIMITS.maxOutputBytes) return text;
  return `${text.slice(0, SANDBOX_LIMITS.maxOutputBytes)}\n… [truncated at ${SANDBOX_LIMITS.maxOutputBytes} bytes]`;
}

function parseSummaryMarker(stdout: string): { passed: number; failed: number } | null {
  const match = stdout.match(/__FSS_SUMMARY__:(\{\s*"passed"\s*:\s*\d+\s*,\s*"failed"\s*:\s*\d+\s*\})/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]) as { passed: number; failed: number };
  } catch {
    return null;
  }
}

function stripSummaryMarker(stdout: string): string {
  return stdout.replace(/\n?__FSS_SUMMARY__:\{\s*"passed"\s*:\s*\d+\s*,\s*"failed"\s*:\s*\d+\s*\}\s*/g, '').trim();
}

function spawnSandboxedFile(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Scrubbed environment — zero inherited API keys or server secrets
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        NODE_ENV: 'test',
        PYTHONDONTWRITEBYTECODE: '1',
        HOME: cwd,
        TMPDIR: cwd,
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < SANDBOX_LIMITS.maxOutputBytes * 2) {
        stdout += chunk.toString('utf8');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < SANDBOX_LIMITS.maxOutputBytes * 2) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: null,
        stdout: clipOutput(stdout),
        stderr: clipOutput(`${stderr}\n${err.message}`),
        timedOut: false,
        durationMs: Math.max(1, Date.now() - started),
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: clipOutput(stdout),
        stderr: clipOutput(stderr),
        timedOut,
        durationMs: Math.max(1, Date.now() - started),
      });
    });
  });
}

export async function executeSandboxRun(req: SandboxRunRequest): Promise<SandboxRunResult> {
  const wallStart = Date.now();
  const caps = getSandboxCapabilities();
  const runner: SandboxRunner =
    req.runner === 'pytest' || req.runner === 'node_test' ? req.runner : 'jest';

  if (!Array.isArray(req.files) || req.files.length === 0) {
    throw new Error('At least one sandbox file is required.');
  }
  if (req.files.length > SANDBOX_LIMITS.maxFiles) {
    throw new Error(`Too many files (${req.files.length}). Max allowed: ${SANDBOX_LIMITS.maxFiles}.`);
  }

  let totalBytes = 0;
  const validatedFiles: SandboxFile[] = [];
  for (const file of req.files) {
    const check = validateSandboxPath(file.path);
    if (!check.ok) throw new Error(check.error);
    const content = typeof file.content === 'string' ? file.content : '';
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > SANDBOX_LIMITS.maxFileBytes) {
      throw new Error(`File "${check.normalized}" exceeds max size (${SANDBOX_LIMITS.maxFileBytes} bytes).`);
    }
    totalBytes += bytes;
    if (totalBytes > SANDBOX_LIMITS.maxTotalBytes) {
      throw new Error(`Total payload exceeds max size (${SANDBOX_LIMITS.maxTotalBytes} bytes).`);
    }
    validatedFiles.push({ path: check.normalized, content });
  }

  const safetyViolation = checkPreflightSafety(validatedFiles);
  if (safetyViolation) {
    throw new Error(`Blocked by sandbox preflight policy: ${safetyViolation}`);
  }

  if (runner === 'pytest' && !caps.pythonVersion) {
    throw new Error('Python 3 runtime is unavailable on this host.');
  }

  const requestedConcurrency = Number.isFinite(req.concurrency) ? Number(req.concurrency) : caps.maxConcurrency;
  const parallelism = Math.max(1, Math.min(caps.maxConcurrency, Math.floor(requestedConcurrency)));
  const timeoutMs = Math.max(
    SANDBOX_LIMITS.minTimeoutMs,
    Math.min(SANDBOX_LIMITS.maxTimeoutMs, Number(req.timeoutMs) || SANDBOX_LIMITS.defaultTimeoutMs)
  );

  let testFiles = validatedFiles
    .filter((f) => isTestFileForRunner(f.path, runner))
    .map((f) => f.path);

  if (Array.isArray(req.selectedTestFiles) && req.selectedTestFiles.length > 0) {
    const selectedSet = new Set(req.selectedTestFiles);
    testFiles = testFiles.filter((p) => selectedSet.has(p));
  }

  if (testFiles.length === 0) {
    throw new Error(
      runner === 'pytest'
        ? 'No Python test files matched (expected test_*.py or *_test.py).'
        : 'No JS test files matched (expected *.test.js or *.spec.js).'
    );
  }

  const warnings: string[] = [];
  let runtimeBackend = 'node:test';
  if (runner === 'jest') {
    runtimeBackend = caps.nativeJestAvailable ? 'jest (native)' : 'node + jest-shim';
    if (!caps.nativeJestAvailable) {
      warnings.push('Native jest binary not installed — running Jest-syntax assertions via isolated Node shim.');
    }
  } else if (runner === 'pytest') {
    runtimeBackend = caps.nativePytestAvailable ? 'pytest (native)' : 'python3 -I + pytest-shim';
    if (!caps.nativePytestAvailable) {
      warnings.push('Native pytest binary not installed — running test_* & unittest via isolated python3 -I shim.');
    }
  }

  const sandboxRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fss-sandbox-'));
  try {
    // Write all validated workspace files strictly confined inside sandboxRoot
    for (const file of validatedFiles) {
      const targetPath = path.resolve(sandboxRoot, file.path);
      if (!targetPath.startsWith(sandboxRoot + path.sep)) {
        throw new Error(`Path confinement violation detected for "${file.path}".`);
      }
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, file.content, 'utf8');
    }

    const jestShimPath = path.join(sandboxRoot, '__fss_jest_shim.cjs');
    const pytestShimPath = path.join(sandboxRoot, '__fss_pytest_shim.py');
    if (runner === 'jest' && !caps.nativeJestAvailable) {
      await fs.writeFile(jestShimPath, JEST_SHIM_CODE, 'utf8');
    }
    if (runner === 'pytest' && !caps.nativePytestAvailable) {
      await fs.writeFile(pytestShimPath, PYTEST_SHIM_CODE, 'utf8');
    }

    const suites = await runWithConcurrency(testFiles, parallelism, async (testFile): Promise<SandboxSuiteResult> => {
      let bin = 'node';
      let args: string[] = [];

      if (runner === 'pytest') {
        if (caps.nativePytestAvailable) {
          bin = 'pytest';
          args = ['-q', testFile];
        } else {
          bin = 'python3';
          args = ['-I', pytestShimPath, testFile];
        }
      } else if (runner === 'jest') {
        if (caps.nativeJestAvailable) {
          bin = 'jest';
          args = ['--runInBand', testFile];
        } else {
          bin = 'node';
          args = [jestShimPath, testFile];
        }
      } else {
        bin = 'node';
        args = ['--test', testFile];
      }

      const out = await spawnSandboxedFile(bin, args, sandboxRoot, timeoutMs);
      const summary = parseSummaryMarker(out.stdout);
      const status: SandboxSuiteResult['status'] = out.timedOut
        ? 'timeout'
        : out.exitCode === 0
        ? 'passed'
        : out.exitCode === null
        ? 'error'
        : 'failed';

      const passedCount = summary ? summary.passed : status === 'passed' ? 1 : 0;
      const failedCount = summary ? summary.failed : status === 'passed' ? 0 : 1;

      return {
        testFile,
        status,
        exitCode: out.exitCode,
        durationMs: out.durationMs,
        passedCount,
        failedCount,
        stdout: stripSummaryMarker(out.stdout),
        stderr: out.stderr.trim(),
        runnerUsed: runtimeBackend,
      };
    });

    const passedSuites = suites.filter((s) => s.status === 'passed').length;
    const failedSuites = suites.length - passedSuites;
    const totalPassedTests = suites.reduce((acc, s) => acc + s.passedCount, 0);
    const totalFailedTests = suites.reduce((acc, s) => acc + s.failedCount, 0);
    const sumSuiteDurationMs = suites.reduce((acc, s) => acc + s.durationMs, 0);

    return {
      ok: failedSuites === 0,
      runnerRequested: runner,
      runtimeBackend,
      parallelism,
      totalSuites: suites.length,
      passedSuites,
      failedSuites,
      totalPassedTests,
      totalFailedTests,
      wallDurationMs: Math.max(1, Date.now() - wallStart),
      sumSuiteDurationMs,
      suites,
      isolatedEnv: true,
      warnings,
    };
  } finally {
    await fs.rm(sandboxRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
