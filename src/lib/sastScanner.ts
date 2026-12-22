/**
 * Pure deterministic defensive static analyzer for code, Dockerfiles, and YAML configs.
 * Complements AI-assisted triage without requiring external shell execution.
 */
import type { AuditSeverity, DefensiveFinding } from './contracts';

interface SastRule {
  ruleId: string;
  tool: DefensiveFinding['tool'];
  severity: AuditSeverity;
  title: string;
  pattern: RegExp;
  remediation: string;
  languages: Array<'all' | 'dockerfile' | 'python' | 'typescript' | 'yaml'>;
}

const SAST_RULES: SastRule[] = [
  {
    ruleId: 'DEF-SEC-001',
    tool: 'semgrep',
    severity: 'critical',
    title: 'Potential hardcoded API key or bearer secret literal',
    pattern: /(api[_-]?key|secret|token|password)\s*[:=]\s*['"](?!MY_|REPLACE_|process\.env|<|\$\{)[A-Za-z0-9_\-]{16,}['"]/i,
    remediation: 'Move credentials to server-side environment variables and reference them via process.env / os.environ.',
    languages: ['all'],
  },
  {
    ruleId: 'DEF-PY-002',
    tool: 'bandit',
    severity: 'high',
    title: 'Subprocess invoked with shell=True enables command injection',
    pattern: /subprocess\.(run|Popen|call)\s*\([\s\S]{0,120}shell\s*=\s*True/,
    remediation: 'Pass arguments as a list with shell=False and strictly validate any user-controlled parameters.',
    languages: ['python', 'all'],
  },
  {
    ruleId: 'DEF-PY-003',
    tool: 'bandit',
    severity: 'high',
    title: 'Dynamic code execution via eval() or exec()',
    pattern: /\b(eval|exec)\s*\(/,
    remediation: 'Replace dynamic evaluation with safe parsing (json.loads, ast.literal_eval) or an explicit dispatch table.',
    languages: ['python', 'typescript', 'all'],
  },
  {
    ruleId: 'DEF-TS-004',
    tool: 'semgrep',
    severity: 'high',
    title: 'Raw HTML sink (dangerouslySetInnerHTML / innerHTML) detected',
    pattern: /\b(dangerouslySetInnerHTML|innerHTML|outerHTML|document\.write)\b/,
    remediation: 'Render content with safe React JSX bindings or sanitize strictly before passing to a sandboxed iframe.',
    languages: ['typescript', 'all'],
  },
  {
    ruleId: 'DEF-CORS-005',
    tool: 'semgrep',
    severity: 'medium',
    title: 'Wildcard CORS origin configuration detected',
    pattern: /(Access-Control-Allow-Origin['"]?\s*[:=]\s*['"]\*['"]|allow_origins\s*=\s*\[\s*['"]\*['"])/i,
    remediation: 'Restrict CORS origins to an explicit allowlist of trusted application domains.',
    languages: ['python', 'typescript', 'yaml', 'all'],
  },
  {
    ruleId: 'DEF-SQL-006',
    tool: 'semgrep',
    severity: 'high',
    title: 'Possible string-interpolated SQL query',
    pattern: /\b(SELECT|INSERT|UPDATE|DELETE)\b[\s\S]{0,80}(\$\{|f["']|\+\s*req\.)/i,
    remediation: 'Use parameterized queries or prepared statements with bound parameters instead of string interpolation.',
    languages: ['python', 'typescript', 'all'],
  },
  {
    ruleId: 'DEF-DOCKER-007',
    tool: 'trivy_config',
    severity: 'medium',
    title: 'Container image explicitly runs as root user',
    pattern: /^\s*USER\s+(root|0)\s*$/im,
    remediation: 'Create and switch to a dedicated non-root user (e.g., USER appuser) in the final container stage.',
    languages: ['dockerfile', 'all'],
  },
  {
    ruleId: 'DEF-DOCKER-008',
    tool: 'trivy_config',
    severity: 'low',
    title: 'Unpinned :latest base image tag reduces build reproducibility',
    pattern: /^\s*FROM\s+[^\s@]+[:-]latest\b/im,
    remediation: 'Pin base images to an explicit version tag and SHA-256 digest.',
    languages: ['dockerfile', 'all'],
  },
  {
    ruleId: 'DEF-NET-009',
    tool: 'trivy_config',
    severity: 'medium',
    title: 'Privileged container mode enabled in configuration',
    pattern: /^\s*privileged\s*:\s*true\s*$/im,
    remediation: 'Disable privileged mode and grant only minimal Linux capabilities required for operation.',
    languages: ['yaml', 'all'],
  },
  {
    ruleId: 'DEF-TLS-010',
    tool: 'pip_audit',
    severity: 'medium',
    title: 'TLS certificate verification disabled in HTTP client',
    pattern: /(verify\s*=\s*False|rejectUnauthorized\s*:\s*false)/i,
    remediation: 'Keep TLS certificate verification enabled and configure a trusted CA bundle when using internal PKI.',
    languages: ['python', 'typescript', 'all'],
  },
];

export type ScanLanguage = 'auto' | 'dockerfile' | 'python' | 'typescript' | 'yaml';

export function detectLanguage(code: string, hint: ScanLanguage = 'auto'): Exclude<ScanLanguage, 'auto'> {
  if (hint !== 'auto') return hint;
  if (/^\s*FROM\s+\S+/im.test(code)) return 'dockerfile';
  if (/^\s*(services:|version:|apiVersion:|kind:)/m.test(code)) return 'yaml';
  if (/\b(def |import |from .+ import |fastapi|subprocess\.)/.test(code)) return 'python';
  return 'typescript';
}

export function runDeterministicSastScan(
  code: string,
  filePath = 'snippet.txt',
  languageHint: ScanLanguage = 'auto'
): DefensiveFinding[] {
  const source = code.trim();
  if (!source) return [];

  const lang = detectLanguage(source, languageHint);
  const findings: DefensiveFinding[] = [];
  const lines = source.split('\n');

  for (const rule of SAST_RULES) {
    if (!rule.languages.includes('all') && !rule.languages.includes(lang)) continue;

    // Match line-by-line first for accurate line numbers, fallback to whole-snippet regex
    let matchedLine: number | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      if (rule.pattern.test(lines[i])) {
        matchedLine = i + 1;
        break;
      }
    }

    if (matchedLine === null && rule.pattern.test(source)) {
      matchedLine = 1;
    }

    if (matchedLine !== null) {
      findings.push({
        id: `scan-${rule.ruleId}-${matchedLine}`,
        tool: rule.tool,
        severity: rule.severity,
        ruleId: rule.ruleId,
        filePath,
        lineNumber: matchedLine,
        cweId: null,
        title: rule.title,
        remediation: rule.remediation,
      });
    }
  }

  if (
    lang === 'dockerfile' &&
    !/^\s*USER\s+(?!root\b|0\b)\S+/im.test(source) &&
    !findings.some((f) => f.ruleId === 'DEF-DOCKER-007')
  ) {
    findings.push({
      id: 'scan-DEF-DOCKER-011-1',
      tool: 'trivy_config',
      severity: 'medium',
      ruleId: 'DEF-DOCKER-011',
      filePath,
      lineNumber: 1,
      cweId: null,
      title: 'Container image lacks explicit non-root USER directive',
      remediation: 'Add a dedicated non-root user (e.g. USER appuser) before ENTRYPOINT/CMD.',
    });
  }

  return findings;
}

/**
 * Deduplicates deterministic and AI-generated defensive findings by ruleId + filePath.
 */
export function mergeDefensiveFindings(
  deterministic: DefensiveFinding[],
  aiFindings: DefensiveFinding[]
): DefensiveFinding[] {
  const seen = new Set<string>();
  const merged: DefensiveFinding[] = [];

  for (const item of [...deterministic, ...aiFindings]) {
    const key = `${item.ruleId.toLowerCase()}::${item.title.toLowerCase().slice(0, 48)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

export const SAMPLE_AUDIT_SNIPPET = `FROM python:3.12-latest
USER root
WORKDIR /app
COPY . /app
RUN pip install fastapi uvicorn requests
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

# main.py excerpt:
# api_key = "DEMO_TOKEN_EXAMPLE_VALUE_00001"
# subprocess.run(f"ls {user_dir}", shell=True)
# requests.get(target_url, verify=False)`;
