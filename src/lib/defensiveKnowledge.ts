/**
 * Pure Defensive Threat-Intel & Public-Knowledge Triage Engine.
 * Strictly zero outbound network probing — extracts, classifies, and safely defangs
 * indicators from pasted logs/advisories alongside curated operational runbooks.
 */

export type IocType = 'url' | 'ipv4' | 'domain' | 'cve' | 'sha256' | 'md5';

export interface ExtractedIndicator {
  type: IocType;
  raw: string;
  defanged: string;
  scope: 'public' | 'private_reserved' | 'metadata' | 'advisory_id' | 'hash';
  note: string;
}

export interface DefensiveRunbook {
  id: string;
  category: 'architecture' | 'security' | 'testing' | 'rag' | 'networking' | 'supply_chain';
  title: string;
  summary: string;
  checklist: string[];
  tags: string[];
}

export function defangText(value: string): string {
  return value
    .replace(/https:\/\//gi, 'hxxps://')
    .replace(/http:\/\//gi, 'hxxp://')
    .replace(/\./g, '[.]');
}

function classifyIpv4(ip: string): { scope: ExtractedIndicator['scope']; note: string } {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return { scope: 'private_reserved', note: 'Invalid octet range' };
  }
  const [a, b] = parts;
  if (a === 169 && b === 254) {
    return { scope: 'metadata', note: 'Link-local / cloud metadata range — block outbound access.' };
  }
  if (a === 127 || a === 0 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) {
    return { scope: 'private_reserved', note: 'Internal / loopback RFC1918 range — verify isolation policy.' };
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return { scope: 'private_reserved', note: 'Tailscale / CGNAT shared address space (RFC6598).' };
  }
  return { scope: 'public', note: 'Public IPv4 — inspect strictly via offline threat-intel feeds.' };
}

/**
 * Deterministically extracts and safely defangs IOCs / advisory IDs from pasted logs or bulletins.
 */
export function extractAndDefangIndicators(rawText: string): ExtractedIndicator[] {
  const text = rawText.slice(0, 32_000);
  const seen = new Set<string>();
  const results: ExtractedIndicator[] = [];

  const push = (item: ExtractedIndicator) => {
    const key = `${item.type}:${item.raw.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  for (const m of text.matchAll(/\bCVE-\d{4}-\d{4,7}\b/gi)) {
    const raw = m[0].toUpperCase();
    push({ type: 'cve', raw, defanged: raw, scope: 'advisory_id', note: 'Verify fix version via OSV / NVD / pip-audit.' });
  }

  for (const m of text.matchAll(/\b[a-f0-9]{64}\b/gi)) {
    const raw = m[0].toLowerCase();
    push({ type: 'sha256', raw, defanged: raw, scope: 'hash', note: 'SHA-256 artifact / file digest.' });
  }

  for (const m of text.matchAll(/\b(?<![a-f0-9])[a-f0-9]{32}(?![a-f0-9])\b/gi)) {
    const raw = m[0].toLowerCase();
    push({ type: 'md5', raw, defanged: raw, scope: 'hash', note: 'Legacy MD5 hash — prefer SHA-256 for integrity verification.' });
  }

  for (const m of text.matchAll(/\bhttps?:\/\/[^\s"'<>)\]]+/gi)) {
    const raw = m[0].replace(/[.,;]+$/, '');
    push({ type: 'url', raw, defanged: defangText(raw), scope: 'public', note: 'Defanged for safe sharing in incident reports.' });
  }

  for (const m of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    const raw = m[0];
    const parts = raw.split('.').map(Number);
    if (parts.some((n) => n > 255)) continue;
    const { scope, note } = classifyIpv4(raw);
    push({ type: 'ipv4', raw, defanged: defangText(raw), scope, note });
  }

  for (const m of text.matchAll(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|tech|ai|edu|gov|local|internal)\b/gi)) {
    const raw = m[0].toLowerCase();
    if (results.some((r) => r.type === 'url' && r.raw.toLowerCase().includes(raw))) continue;
    const isInternal = raw.endsWith('.local') || raw.endsWith('.internal');
    push({
      type: 'domain',
      raw,
      defanged: defangText(raw),
      scope: isInternal ? 'private_reserved' : 'public',
      note: isInternal ? 'Internal DNS zone — should not resolve externally.' : 'Check domain allowlist before LAM navigation.',
    });
  }

  return results;
}

export const DEFENSIVE_RUNBOOKS: DefensiveRunbook[] = [
  {
    id: 'rb-sandbox-isolation',
    category: 'security',
    title: 'Zero-Trust Multi-File Test Sandbox Hardening',
    summary: 'Isolate untrusted Jest/Pytest runner pods with read-only rootfs, cap_drop ALL, no egress, and ephemeral temp volumes.',
    checklist: [
      'Normalize virtual paths and enforce resolvedPath.startsWith(sandboxRoot + path.sep).',
      'Spawn test runners strictly with shell: false and scrubbed environment variables.',
      'Enforce per-suite wall-clock timeout (SIGKILL) and stdout/stderr truncation caps.',
      'Always remove mkdtemp workspaces inside finally blocks.',
    ],
    tags: ['sandbox', 'docker', 'jest', 'pytest', 'isolation'],
  },
  {
    id: 'rb-parallel-ci',
    category: 'testing',
    title: 'Parallel Multi-File CI Test Strategy (Jest & Pytest)',
    summary: 'Scale verification throughput safely using bounded worker pools matched to CPU core count without flaky cross-suite state.',
    checklist: [
      'Keep each test file self-contained with zero shared mutable filesystem state.',
      'Cap worker concurrency to CPU core count (e.g., 4 workers on 4 vCPU).',
      'Emit deterministic pass/fail counts and per-suite latency to detect regressions.',
      'Fail release gates automatically on timeout or non-zero exit codes.',
    ],
    tags: ['ci', 'parallel', 'jest', 'pytest', 'testing'],
  },
  {
    id: 'rb-supply-chain',
    category: 'supply_chain',
    title: 'SBOM, Lockfiles & CVE Triage Workflow',
    summary: 'Maintain reproducible Python and Node dependency graphs using hash-pinned locks, CycloneDX SBOMs, pip-audit, and Trivy.',
    checklist: [
      'Pin base Docker images by explicit version tag and SHA-256 digest.',
      'Generate CycloneDX SBOMs on every CI build and store alongside release manifests.',
      'Triage critical/high CVEs via pip-audit, Trivy config scans, and Semgrep rules.',
      'Verify model weights downloaded by model_sync.py against expected SHA-256 sums.',
    ],
    tags: ['sbom', 'cve', 'cyclonedx', 'pip-audit', 'trivy'],
  },
  {
    id: 'rb-tailscale-hybrid',
    category: 'networking',
    title: 'Hybrid VPS + Tailscale GPU Zero-Trust Mesh',
    summary: 'Keep control plane lightweight on a public VPS while offloading 14B–32B inference and ComfyUI over private Tailscale ACLs.',
    checklist: [
      'Bind internal services strictly to rag_mem_net / core_ai_net with no public port exposure.',
      'Enforce explicit Tailscale ACL rules permitting only VPS->GPU worker inference ports.',
      'Trip circuit breakers after 3 consecutive timeouts and fall back to local quantized CPU weights.',
      'Keep Caddy edge proxy terminating TLS and forwarding minimal client hints.',
    ],
    tags: ['tailscale', 'hybrid', 'gpu', 'circuit-breaker', 'acl'],
  },
  {
    id: 'rb-graphrag-tuning',
    category: 'rag',
    title: 'Hierarchical GraphRAG (Qdrant + LightRAG) Tuning',
    summary: 'Combine dense BGE-M3 vectors, lexical overlap, and entity-relation subgraphs to achieve long-context fidelity on modest hardware.',
    checklist: [
      'Prefer mix/hybrid mode over naive vector-only search for multi-hop architecture questions.',
      'Chunk documents by semantic paragraph boundaries with stable source IDs.',
      'Re-rank top candidates before synthesis to prevent context window drift.',
      'Snapshot Qdrant collections and LightRAG graphs before schema migrations.',
    ],
    tags: ['graphrag', 'lightrag', 'qdrant', 'bge-m3', 'rag'],
  },
  {
    id: 'rb-ioc-hygiene',
    category: 'architecture',
    title: 'Public-Indicator & Advisory Hygiene Protocol',
    summary: 'Safely inspect incident logs, CVEs, hashes, and public domains offline without triggering unintended outbound connections.',
    checklist: [
      'Always defang URLs (hxxps://) and IPv4/domains ([.]) before pasting into tickets or chat.',
      'Separate cloud metadata (169.254.169.254) and RFC1918 ranges from public indicators.',
      'Document SHA-256 checksums instead of relying solely on legacy MD5 hashes.',
      'Use allowlisted documentation hosts for any read-only LAM verification.',
    ],
    tags: ['osint', 'defensive', 'ioc', 'cve', 'defang', 'triage'],
  },
];

export function searchDefensiveRunbooks(query: string): DefensiveRunbook[] {
  const q = query.trim().toLowerCase();
  if (!q) return DEFENSIVE_RUNBOOKS;
  return DEFENSIVE_RUNBOOKS.filter(
    (rb) =>
      rb.title.toLowerCase().includes(q) ||
      rb.summary.toLowerCase().includes(q) ||
      rb.category.toLowerCase().includes(q) ||
      rb.tags.some((t) => t.toLowerCase().includes(q)) ||
      rb.checklist.some((c) => c.toLowerCase().includes(q))
  );
}

export const SAMPLE_ADVISORY_LOG = `2026-12-21T08:14:22Z WARN Advisory review triggered for CVE-2026-10421 affecting pinned container image.
Check artifact digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
Reference bulletin: https://owasp.org/www-project-top-ten/
Blocked outbound call attempt to http://169.254.169.254/latest/meta-data/ from worker 100.64.0.42
Allowed documentation check on docs.tailscale.com and suspicious domain telemetry-drop.example.com`;
