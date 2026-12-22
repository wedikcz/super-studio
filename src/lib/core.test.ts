import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateKvCacheGb,
  estimateWeightsVramGb,
  generateComposeOverride,
  generateEnvFile,
  resolveTierFromHardware,
} from './autoProfiler';
import { computeAdaptationPolicy, detectClientClass } from './deviceAdapter';
import { classifyIntent } from './intentRouter';
import { attemptHalfOpenProbe, recordWorkerFailure, recordWorkerSuccess, summarizeClusterHealth } from './circuitBreaker';
import { applyUnifiedDiffHunks, buildUnifiedDiffHunk, sha256Hex, validateHunkHeader } from './diffPatcher';
import type { CircuitBreakerRecord } from './contracts';

test('autoProfiler resolves VPS micro vs Workstation GPU vs Hybrid Split', () => {
  const micro = resolveTierFromHardware({
    hostname: 'vps-micro',
    cpuArch: 'arm64',
    cpuCoresPhysical: 2,
    cpuCoresLogical: 2,
    ramTotalMb: 6144,
    diskFreeGb: 40,
    gpuVendor: 'none',
    gpuCount: 0,
    gpuVramPerCardMb: 0,
  });
  assert.equal(micro.tier, 'tier0_vps_micro');
  assert.equal(micro.mediaVideoEnabled, false);
  assert.equal(micro.hybridSplitMode, false);

  const hybrid = resolveTierFromHardware({
    hostname: 'vps-control',
    cpuArch: 'x86_64',
    cpuCoresPhysical: 4,
    cpuCoresLogical: 4,
    ramTotalMb: 16384,
    diskFreeGb: 120,
    gpuVendor: 'none',
    gpuCount: 0,
    gpuVramPerCardMb: 0,
    tailscaleGpuUrl: 'http://100.64.0.42:8000',
    tailscaleWorkerVramMb: 24576,
  });
  assert.equal(hybrid.tier, 'tier3_gpu_16_24gb');
  assert.equal(hybrid.hybridSplitMode, true);
  assert.equal(hybrid.mediaVideoEnabled, true);

  const env = generateEnvFile(
    {
      hostname: 'vps-control',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 4,
      cpuCoresLogical: 4,
      ramTotalMb: 16384,
      diskFreeGb: 120,
      gpuVendor: 'none',
      gpuCount: 0,
      gpuVramPerCardMb: 0,
      tailscaleGpuUrl: 'http://100.64.0.42:8000',
      tailscaleWorkerVramMb: 24576,
    },
    hybrid
  );
  assert.match(env, /HYBRID_SPLIT_MODE=true/);
  assert.match(env, /SUPERSTUDIO_TIER=tier3_gpu_16_24gb/);

  const override = generateComposeOverride(
    {
      hostname: 'vps-control',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 4,
      cpuCoresLogical: 4,
      ramTotalMb: 16384,
      diskFreeGb: 120,
      gpuVendor: 'none',
      gpuCount: 0,
      gpuVramPerCardMb: 0,
    },
    micro
  );
  assert.match(override, /cap_drop: \["ALL"\]/);
  assert.match(override, /:ro/);
});

test('VRAM & KV-cache sizing formulas return positive bounded values', () => {
  const wt = estimateWeightsVramGb(8, 'Q4_K_M');
  assert.equal(wt, 5.57);
  const kv = estimateKvCacheGb(36, 8, 128, 16384, 2, 1);
  assert.ok(kv > 1 && kv < 5);
});

test('deviceAdapter classifies desktop, mobile, tablet, and cli_api correctly', () => {
  assert.equal(
    detectClientClass({
      userAgent: 'curl/8.7.1',
      secChUaMobile: null,
      viewportWidthPx: 1440,
      viewportHeightPx: 900,
      saveData: false,
      effectiveConnectionType: '4g',
      touchCapable: false,
    }),
    'cli_api'
  );

  const mobile = computeAdaptationPolicy({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
    secChUaMobile: true,
    viewportWidthPx: 390,
    viewportHeightPx: 844,
    saveData: true,
    effectiveConnectionType: '3g',
    touchCapable: true,
  });
  assert.equal(mobile.clientClass, 'mobile');
  assert.equal(mobile.bandwidthClass, 'constrained');
  assert.equal(mobile.autoVoiceSummary, true);
  assert.equal(mobile.media.imageFormat, 'avif');
  assert.equal(mobile.enableLiveCanvas, false);

  const desktop = computeAdaptationPolicy({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    secChUaMobile: false,
    viewportWidthPx: 1440,
    viewportHeightPx: 900,
    saveData: false,
    effectiveConnectionType: '4g',
    touchCapable: false,
  });
  assert.equal(desktop.layoutMode, 'split_screen');
  assert.equal(desktop.enableLiveCanvas, true);
});

test('intentRouter routes defensive audits, podcasts, canvas, and deep thinking', () => {
  assert.equal(classifyIntent('Run Semgrep and pip-audit on Dockerfile', false).primaryIntent, 'defensive_audit');
  assert.equal(classifyIntent('Create a NotebookLM two-host podcast script', false).primaryIntent, 'notebooklm_podcast');
  assert.equal(classifyIntent('Build a Tailwind HTML dashboard artifact', false).primaryIntent, 'code_canvas');
  assert.equal(classifyIntent('Generate Wan 2.1 video clip', false).requiresGpuWorker, true);
  assert.equal(classifyIntent('Explain the distributed lock consensus trade-offs', true).primaryIntent, 'deep_thinking');
});

test('circuitBreaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED', () => {
  const base: CircuitBreakerRecord = {
    worker: 'media_comfyui',
    nodeLocation: 'tailscale_gpu',
    endpointUrl: 'http://100.64.0.42:8188',
    state: 'closed',
    consecutiveFailures: 0,
    failureThreshold: 3,
    resetTimeoutSeconds: 60,
    lastError: null,
    latencyMs: 42,
    queueDepth: 0,
    lastStateChangeAt: '2026-12-21T00:00:00.000Z',
  };
  const f1 = recordWorkerFailure(base, 'timeout');
  assert.equal(f1.state, 'closed');
  const f2 = recordWorkerFailure(f1, 'timeout');
  assert.equal(f2.state, 'closed');
  const f3 = recordWorkerFailure(f2, 'connection refused');
  assert.equal(f3.state, 'open');
  assert.equal(f3.queueDepth, 1);
  assert.equal(summarizeClusterHealth([f3]), 'degraded');

  const halfOpen = attemptHalfOpenProbe(f3);
  assert.equal(halfOpen.state, 'half_open');

  const recovered = recordWorkerSuccess(halfOpen, 29);
  assert.equal(recovered.state, 'closed');
  assert.equal(recovered.queueDepth, 0);
  assert.equal(summarizeClusterHealth([recovered]), 'healthy');
});

test('diffPatcher builds, validates, applies hunks cleanly, and computes SHA-256', async () => {
  const original = ['line 1', 'line 2', 'line 3', 'line 4'].join('\n');
  const updated = ['line 1', 'line TWO', 'line 3', 'line 4'].join('\n');
  const hunk = buildUnifiedDiffHunk(original, updated, 'Capitalize line 2');
  assert.ok(hunk !== null);
  assert.equal(validateHunkHeader(hunk.hunkHeader), true);

  const applied = applyUnifiedDiffHunks(original, [hunk]);
  assert.equal(applied.appliedCleanly, true);
  assert.equal(applied.content, updated);

  const hash = await sha256Hex('abc');
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('reasoning ToT prunes weak branches and selects highest composite winner', async () => {
  const { buildSampleTotResult, computeCompositeScore, estimatePodcastDurationSeconds, buildSamplePodcastScript } =
    await import('./reasoning');
  assert.equal(computeCompositeScore(1, 1, 1, 1), 1);
  assert.equal(computeCompositeScore(0, 0, 0, 0), 0);

  const res = buildSampleTotResult('Hybrid VPS + Tailscale GPU failover', 0.65);
  assert.equal(res.prunedNodes, 2);
  assert.equal(res.winningNodeId, 'n-2b');
  assert.ok(res.confidence >= 0.9);

  const script = buildSamplePodcastScript('Opaque-origin Canvas sandboxing');
  assert.ok(script.turns.length >= 4);
  assert.ok(estimatePodcastDurationSeconds(script.turns) >= 20);
});

test('graphRag chunks documents, extracts entities/edges, and respects naive vs mix modes', async () => {
  const { SEED_GRAPHRAG_DOCS, extractKnowledgeGraph, queryGraphRag } = await import('./graphRag');
  const graph = extractKnowledgeGraph(SEED_GRAPHRAG_DOCS);
  assert.ok(graph.entities.length >= 8);
  assert.ok(graph.edges.length >= 6);

  const mixRes = queryGraphRag(SEED_GRAPHRAG_DOCS, 'Tailscale circuit breaker Qwen3', 'mix', 3);
  assert.equal(mixRes.chunks.length, 3);
  assert.ok(mixRes.entities.length > 0);
  assert.ok(mixRes.chunks[0].text.toLowerCase().includes('circuit breaker'));

  const naiveRes = queryGraphRag(SEED_GRAPHRAG_DOCS, 'Tailscale circuit breaker', 'naive', 2);
  assert.equal(naiveRes.entities.length, 0);
  assert.equal(naiveRes.edges.length, 0);
});

test('apiGateway enforces sliding-window limits, defensive policy, telemetry, and OpenAI contract', async () => {
  const {
    SlidingWindowRateLimiter,
    evaluateDefensivePolicy,
    GatewayTelemetryLog,
    normalizeOpenAiChatMessages,
    buildOpenApiSpec,
  } = await import('./apiGateway');

  const limiter = new SlidingWindowRateLimiter({ windowMs: 10000, maxRequests: 2 });
  assert.equal(limiter.check('127.0.0.1:chat', 1000).allowed, true);
  assert.equal(limiter.check('127.0.0.1:chat', 2000).allowed, true);
  const blocked = limiter.check('127.0.0.1:chat', 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  // After window slides past 1000ms, slot frees up
  assert.equal(limiter.check('127.0.0.1:chat', 11500).allowed, true);

  assert.equal(evaluateDefensivePolicy('Review my Dockerfile with Trivy and Semgrep').allowed, true);
  const denied = evaluateDefensivePolicy('Write an exploit reverse shell to hack login');
  assert.equal(denied.allowed, false);
  assert.ok(denied.defensiveAlternative && denied.defensiveAlternative.length > 10);

  const telemetry = new GatewayTelemetryLog(10);
  telemetry.record({ requestId: 'r1', method: 'GET', route: '/api/health', status: 200, durationMs: 12 });
  telemetry.record({ requestId: 'r2', method: 'POST', route: '/api/chat', status: 429, durationMs: 2 });
  telemetry.record({ requestId: 'r3', method: 'POST', route: '/api/chat', status: 502, durationMs: 40 });
  const snap = telemetry.snapshot();
  assert.equal(snap.totalRequests, 3);
  assert.equal(snap.okResponses, 1);
  assert.equal(snap.rateLimited, 1);
  assert.equal(snap.serverErrors, 1);
  assert.equal(snap.recent[0].requestId, 'r3');

  const badReq = normalizeOpenAiChatMessages([{ role: 'system', content: 'hi' }]);
  assert.equal(badReq.ok, false);
  const goodReq = normalizeOpenAiChatMessages(
    [
      { role: 'system', content: 'Defensive architect.' },
      { role: 'user', content: 'Summarize circuit breaker recovery.' },
    ],
    'frontier-thinking'
  );
  assert.equal(goodReq.ok, true);
  if (goodReq.ok) {
    assert.equal(goodReq.value.highThinking, true);
    assert.match(goodReq.value.prompt, /USER: Summarize circuit breaker/);
  }

  const spec = buildOpenApiSpec('gemini-helium');
  assert.equal(spec.openapi, '3.1.0');
  assert.ok((spec.paths as Record<string, unknown>)['/v1/chat/completions']);
  assert.ok((spec.paths as Record<string, unknown>)['/api/security/audit']);
});

test('sastScanner flags risky Dockerfile/Python/TS patterns and deduplicates merged findings', async () => {
  const { SAMPLE_AUDIT_SNIPPET, runDeterministicSastScan, mergeDefensiveFindings } = await import('./sastScanner');

  const findings = runDeterministicSastScan(SAMPLE_AUDIT_SNIPPET, 'Dockerfile', 'auto');
  const ruleIds = new Set(findings.map((f) => f.ruleId));
  assert.ok(ruleIds.has('DEF-SEC-001'));
  assert.ok(ruleIds.has('DEF-PY-002'));
  assert.ok(ruleIds.has('DEF-DOCKER-007'));
  assert.ok(ruleIds.has('DEF-DOCKER-008'));
  assert.ok(ruleIds.has('DEF-TLS-010'));

  const merged = mergeDefensiveFindings(findings, [findings[0]]);
  assert.equal(merged.length, findings.length);
});

test('providerAdapters translates Anthropic/OpenAI contracts and runs allowlisted tools safely', async () => {
  const {
    normalizeAnthropicMessagesRequest,
    normalizeOpenAiResponsesRequest,
    formatAnthropicMessageEnvelope,
    formatOpenAiResponsesEnvelope,
    formatOpenAiCompletionChunk,
    executeStudioTool,
  } = await import('./providerAdapters');

  const anthropic = normalizeAnthropicMessagesRequest({
    model: 'claude-sonnet-4',
    system: [{ type: 'text', text: 'Be concise.' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Audit Dockerfile' }] }],
    stream: true,
  });
  assert.equal(anthropic.ok, true);
  if (anthropic.ok) {
    assert.equal(anthropic.value.highThinking, true);
    assert.equal(anthropic.value.stream, true);
    assert.equal(anthropic.value.systemInstruction, 'Be concise.');
  }

  const responses = normalizeOpenAiResponsesRequest({
    model: 'o3-mini',
    instructions: 'Defensive only.',
    input: 'Explain circuit breakers.',
    reasoning: { effort: 'high' },
  });
  assert.equal(responses.ok, true);
  if (responses.ok) {
    assert.equal(responses.value.highThinking, true);
  }

  const msgEnv = formatAnthropicMessageEnvelope('msg_1', 'claude-sonnet-4', 'OK', 20);
  assert.equal(msgEnv.type, 'message');
  assert.equal(msgEnv.content[0].text, 'OK');

  const resEnv = formatOpenAiResponsesEnvelope('resp_1', 'o3-mini', 'Done', 40);
  assert.equal(resEnv.object, 'response');
  assert.equal(resEnv.output_text, 'Done');

  const sseChunk = formatOpenAiCompletionChunk('cmpl_1', 'gemini-helium', 'Hi', null);
  assert.match(sseChunk, /^data: \{.*"content":"Hi"/);

  const routesTool = executeStudioTool('list_studio_routes', {}, 'gemini-helium');
  assert.equal(routesTool.ok, true);
  assert.match(routesTool.summary, /active gateway routes/);

  const tierTool = executeStudioTool('resolve_hardware_tier', { ramGb: 16, gpuVramGb: 0, tailscaleGpuVramGb: 24 }, 'gemini-helium');
  assert.equal(tierTool.ok, true);

  const unknownTool = executeStudioTool('exec_shell_cmd', { cmd: 'whoami' }, 'gemini-helium');
  assert.equal(unknownTool.ok, false);
  assert.match(unknownTool.summary, /allowlist/i);
});

test('superAgentDag computes acyclic waves, blocks SSRF metadata/cycles, enforces T2+ gates and kill switch', async () => {
  const {
    buildSampleSuperAgentMission,
    computeDagWaves,
    evaluateLamActionPolicy,
    stepMissionWave,
    approveDagNode,
    killMission,
  } = await import('./superAgentDag');

  const mission = buildSampleSuperAgentMission();
  const dag = computeDagWaves(mission.nodes);
  assert.equal(dag.valid, true);
  assert.ok(dag.waves.length >= 4);

  // SSRF metadata & offline scope enforcement
  const metadataBlocked = evaluateLamActionPolicy(
    { actionType: 'navigate', targetUrl: 'http://169.254.169.254/latest/meta-data/', description: 'fetch' },
    'allowlist'
  );
  assert.equal(metadataBlocked.allowed, false);

  const privateBlocked = evaluateLamActionPolicy(
    { actionType: 'navigate', targetUrl: 'https://192.168.1.10/admin', description: 'fetch' },
    'allowlist'
  );
  assert.equal(privateBlocked.allowed, false);

  const docsAllowed = evaluateLamActionPolicy(
    { actionType: 'navigate', targetUrl: 'https://docs.tailscale.com/kb/1018/acls', description: 'read docs' },
    'allowlist'
  );
  assert.equal(docsAllowed.allowed, true);
  assert.equal(docsAllowed.tier, 'T1');

  const offlineBlocked = evaluateLamActionPolicy(
    { actionType: 'navigate', targetUrl: 'https://docs.tailscale.com/kb/1018/acls', description: 'read docs' },
    'offline'
  );
  assert.equal(offlineBlocked.allowed, false);

  // Cycle detection
  const cyclic = computeDagWaves([
    { ...mission.nodes[0], id: 'a', dependsOn: ['b'] },
    { ...mission.nodes[0], id: 'b', dependsOn: ['a'] },
  ]);
  assert.equal(cyclic.valid, false);
  assert.equal(cyclic.cycleNodes.length, 2);

  // Wave stepping & HITL approval gate
  const stepped = stepMissionWave(mission);
  assert.equal(stepped.nodes.find((n) => n.id === 'n-plan')?.status, 'completed');
  assert.equal(mission.nodes.find((n) => n.id === 'n-lam-submit')?.status, 'awaiting_approval');

  const approved = approveDagNode(stepped, 'n-lam-submit');
  assert.equal(approved.nodes.find((n) => n.id === 'n-lam-submit')?.status, 'pending');

  const killed = killMission(approved);
  assert.equal(killed.nodes.find((n) => n.id === 'n-plan')?.status, 'completed');
  assert.equal(killed.nodes.find((n) => n.id === 'n-lam-submit')?.status, 'killed');
});

test('sandboxContracts enforces strict path validation, runner matching, and bounded concurrency', async () => {
  const { validateSandboxPath, isTestFileForRunner, runWithConcurrency, SANDBOX_PRESETS } = await import('./sandboxContracts');

  assert.deepEqual(validateSandboxPath('tests/math.test.js'), { ok: true, normalized: 'tests/math.test.js' });
  assert.equal(validateSandboxPath('../escape.js').ok, false);
  assert.equal(validateSandboxPath('/etc/passwd').ok, false);
  assert.equal(validateSandboxPath('C:\\win\\a.js').ok, false);
  assert.equal(validateSandboxPath('tests/bad.sh').ok, false);
  assert.equal(validateSandboxPath('tests/null\0.js').ok, false);

  assert.equal(isTestFileForRunner('tests/math.test.js', 'jest'), true);
  assert.equal(isTestFileForRunner('src/math.js', 'jest'), false);
  assert.equal(isTestFileForRunner('tests/test_breaker.py', 'pytest'), true);
  assert.equal(isTestFileForRunner('tests/breaker_test.py', 'pytest'), true);
  assert.equal(isTestFileForRunner('app/breaker.py', 'pytest'), false);

  assert.ok(SANDBOX_PRESETS.some((p) => p.runner === 'jest' && p.files.length >= 4));
  assert.ok(SANDBOX_PRESETS.some((p) => p.runner === 'pytest' && p.files.length >= 4));

  let active = 0;
  let peak = 0;
  const out = await runWithConcurrency([10, 20, 30, 40, 50], 2, async (v) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    return v * 2;
  });
  assert.deepEqual(out, [20, 40, 60, 80, 100]);
  assert.ok(peak <= 2);
});

test('defensiveKnowledge extracts/defangs indicators offline, classifies metadata/RFC1918, and filters runbooks', async () => {
  const {
    SAMPLE_ADVISORY_LOG,
    defangText,
    extractAndDefangIndicators,
    searchDefensiveRunbooks,
  } = await import('./defensiveKnowledge');

  assert.equal(defangText('https://example.org/a'), 'hxxps://example[.]org/a');

  const indicators = extractAndDefangIndicators(SAMPLE_ADVISORY_LOG);
  assert.ok(indicators.some((i) => i.type === 'cve' && i.raw === 'CVE-2026-10421'));
  assert.ok(indicators.some((i) => i.type === 'sha256'));
  assert.ok(indicators.some((i) => i.type === 'url' && i.defanged.startsWith('hxxps://owasp[.]org')));
  assert.ok(indicators.some((i) => i.type === 'ipv4' && i.raw === '169.254.169.254' && i.scope === 'metadata'));
  assert.ok(indicators.some((i) => i.type === 'ipv4' && i.raw === '100.64.0.42' && i.scope === 'private_reserved'));
  assert.ok(indicators.some((i) => i.type === 'domain' && i.raw === 'docs.tailscale.com'));

  const sandboxHits = searchDefensiveRunbooks('jest');
  assert.ok(sandboxHits.length >= 2);
  assert.equal(searchDefensiveRunbooks('nonexistent-xyz-token').length, 0);
});

test('reflexionEngine validates core runtime contracts with field-level diagnostics', async () => {
  const { SAMPLE_CONTRACT_PAYLOADS, validateContractPayload } = await import('./reflexionEngine');

  assert.equal(validateContractPayload('HardwareProbeInput', SAMPLE_CONTRACT_PAYLOADS.HardwareProbeInput).ok, true);
  assert.equal(validateContractPayload('SandboxRunRequest', SAMPLE_CONTRACT_PAYLOADS.SandboxRunRequest).ok, true);
  assert.equal(validateContractPayload('DefensiveAuditRequest', SAMPLE_CONTRACT_PAYLOADS.DefensiveAuditRequest).ok, true);
  assert.equal(validateContractPayload('KnowledgeTriageRequest', SAMPLE_CONTRACT_PAYLOADS.KnowledgeTriageRequest).ok, true);
  assert.equal(validateContractPayload('DagPlanRequest', SAMPLE_CONTRACT_PAYLOADS.DagPlanRequest).ok, true);

  const badSandbox = validateContractPayload('SandboxRunRequest', {
    runner: 'invalid_runner',
    concurrency: 99,
    files: [{ path: '../evil.js', content: 123 }],
  });
  assert.equal(badSandbox.ok, false);
  assert.ok(badSandbox.issues.some((i) => i.field === 'runner'));
  assert.ok(badSandbox.issues.some((i) => i.field === 'concurrency'));
  assert.ok(badSandbox.issues.some((i) => i.field === 'files[0].path'));
  assert.ok(badSandbox.issues.some((i) => i.field === 'files[0].content'));
});

test('reflexionEngine formats Prometheus metrics accurately with safe label escaping', async () => {
  const { formatPrometheusMetrics } = await import('./reflexionEngine');

  const output = formatPrometheusMetrics({
    uptimeSeconds: 125.7,
    model: 'gemini-"helium"',
    geminiConfigured: true,
    totalRequests: 42,
    okResponses: 38,
    clientErrors: 3,
    serverErrors: 0,
    rateLimited: 1,
    avgLatencyMs: 18,
    sandboxRunsTotal: 5,
    sandboxRunsPassed: 4,
    sandboxRunsFailed: 1,
    reflexionFixesTotal: 2,
    triageRunsTotal: 3,
    breakersOpen: 1,
    breakersHalfOpen: 0,
  });

  assert.match(output, /fss_uptime_seconds 125/);
  assert.match(output, /fss_model_configured\{model="gemini-\\"helium\\""\} 1/);
  assert.match(output, /fss_sandbox_runs_total\{outcome="passed"\} 4/);
  assert.match(output, /fss_cluster_breakers_state\{state="open"\} 1/);
});

test('reflexionEngine validates auto-fix patch paths and rejects traversal or empty payloads', async () => {
  const { validateAutoFixPatches } = await import('./reflexionEngine');

  assert.equal(validateAutoFixPatches([]).ok, false);
  assert.equal(validateAutoFixPatches([{ path: '../hack.js', content: 'x' }]).ok, false);
  assert.equal(validateAutoFixPatches([{ path: '/etc/passwd', content: 'x' }]).ok, false);

  const ok = validateAutoFixPatches([{ path: 'src/math.js', content: 'module.exports = { ok: true };' }]);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.patches.length, 1);
    assert.equal(ok.patches[0].path, 'src/math.js');
  }
});

test('graphExpansion enriches defensive OSINT briefs, checks allowlisted hosts, and merges dynamic graph nodes', async () => {
  const {
    SAMPLE_OSINT_BRIEF,
    buildOsintGraphExpansion,
    isAllowlistedResearchHost,
    mergeDynamicGraph,
  } = await import('./graphExpansion');

  assert.equal(isAllowlistedResearchHost('https://docs.tailscale.com/kb/1018/acls').allowed, true);
  assert.equal(isAllowlistedResearchHost('https://169.254.169.254/latest/meta-data/').allowed, false);
  assert.equal(isAllowlistedResearchHost('https://evil.example.org/probe').allowed, false);

  const exp = buildOsintGraphExpansion('Hybrid Gateway Hardening', SAMPLE_OSINT_BRIEF, 'allowlisted_docs');
  assert.ok(exp.indicators.some((i) => i.type === 'cve' && i.raw === 'CVE-2026-10421'));
  assert.ok(exp.newEntities.some((e) => e.type === 'cve'));
  assert.ok(exp.newEntities.some((e) => e.type === 'indicator'));
  assert.ok(exp.newEntities.some((e) => e.type === 'policy'));
  assert.ok(exp.newEdges.length >= 3);
  assert.ok(exp.allowlistedSourcesChecked.length >= 1);

  const merged = mergeDynamicGraph(
    [{ id: 'gateway', label: 'FastAPI Gateway', type: 'service', mentions: 2 }],
    [],
    exp.newEntities,
    exp.newEdges,
    20
  );
  assert.ok(merged.entities.length >= 5);
  assert.ok(merged.edges.length >= 2);
});

test('workspaceTree builds sorted nested file trees, plans multi-file diffs, and applies selected patches atomically', async () => {
  const {
    OFFLINE_MULTI_FILE_PATCHES,
    SEED_CANVAS_WORKSPACE,
    applyMultiFilePatchPlan,
    buildFileTree,
    buildMultiFilePatchPlan,
  } = await import('./workspaceTree');

  const tree = buildFileTree(SEED_CANVAS_WORKSPACE);
  // Directories should come before root-level files
  assert.equal(tree[0].kind, 'dir');
  assert.equal(tree[tree.length - 1].path, 'index.html');

  const patchRes = buildMultiFilePatchPlan(
    SEED_CANVAS_WORKSPACE,
    OFFLINE_MULTI_FILE_PATCHES[0].generate(SEED_CANVAS_WORKSPACE),
    OFFLINE_MULTI_FILE_PATCHES[0].summary,
    'offline_template'
  );
  assert.equal(patchRes.ok, true);
  if (patchRes.ok) {
    assert.equal(patchRes.plan.patches.length, 3);
    // Apply only 2 of the 3 patches selectively
    const accepted = new Set(['index.html', 'infra/Dockerfile']);
    const updated = applyMultiFilePatchPlan(SEED_CANVAS_WORKSPACE, patchRes.plan, accepted);
    assert.ok(updated.find((f) => f.path === 'infra/Dockerfile')?.content.includes('USER appuser'));
    assert.ok(updated.find((f) => f.path === 'index.html')?.content.includes('zero-egress-banner'));
    // Unselected file remains unchanged
    assert.equal(
      updated.find((f) => f.path === 'docs/architecture.md')?.content,
      SEED_CANVAS_WORKSPACE.find((f) => f.path === 'docs/architecture.md')?.content
    );
  }

  const badPlan = buildMultiFilePatchPlan(SEED_CANVAS_WORKSPACE, [
    { path: '../escape.js', action: 'create', content: 'bad' },
  ], 'bad');
  assert.equal(badPlan.ok, false);

  const badDockerTraversal = buildMultiFilePatchPlan(SEED_CANVAS_WORKSPACE, [
    { path: '../Dockerfile', action: 'create', content: 'FROM alpine' },
  ], 'bad');
  assert.equal(badDockerTraversal.ok, false);

  const badDockerAbs = buildMultiFilePatchPlan(SEED_CANVAS_WORKSPACE, [
    { path: '/Dockerfile', action: 'create', content: 'FROM alpine' },
  ], 'bad');
  assert.equal(badDockerAbs.ok, false);
});

test('SuperLAM studio tools, DEF-DOCKER-011 non-root check, and OSINT allowlist filter integrate cleanly', async () => {
  const { runDeterministicSastScan } = await import('./sastScanner');
  const { executeStudioTool, STUDIO_TOOL_DECLARATIONS } = await import('./providerAdapters');
  const { buildOsintGraphExpansion, SAMPLE_OSINT_BRIEF } = await import('./graphExpansion');

  assert.equal(STUDIO_TOOL_DECLARATIONS.length, 7);

  // Dockerfile lacking non-root USER should trigger DEF-DOCKER-011; once hardened it clears
  const unhardenedFindings = runDeterministicSastScan('FROM python:3.12-slim\nCMD ["python"]', 'infra/Dockerfile', 'dockerfile');
  assert.ok(unhardenedFindings.some((f) => f.ruleId === 'DEF-DOCKER-011'));
  const hardenedFindings = runDeterministicSastScan('FROM python:3.12-slim\nUSER appuser\nCMD ["python"]', 'infra/Dockerfile', 'dockerfile');
  assert.equal(hardenedFindings.some((f) => f.ruleId === 'DEF-DOCKER-011'), false);

  // Studio tools work end-to-end
  const osintTool = executeStudioTool('expand_osint_knowledge_graph', { topic: 'Gateway Advisory', rawIntel: SAMPLE_OSINT_BRIEF }, 'gemini-helium');
  assert.equal(osintTool.ok, true);

  const lamBlocked = executeStudioTool(
    'validate_lam_action_policy',
    { actionType: 'navigate', targetUrl: 'http://169.254.169.254/latest/meta-data/', description: 'Probe metadata' },
    'gemini-helium'
  );
  assert.equal(lamBlocked.ok, false);

  const exp = buildOsintGraphExpansion('Allowlist Audit', SAMPLE_OSINT_BRIEF, 'allowlisted_docs');
  assert.ok(exp.allowlistedSourcesChecked.some((u) => u.includes('tailscale')));
  assert.ok(exp.rejectedNonAllowlistUrls.some((u) => u.includes('169[.]254')));
});

test('osintWrappers & deepResearchEngine execute 2-hop GraphRAG research, score strategies, and report hotspots', async () => {
  const { OSINT_WRAPPER_CATALOG, executeOsintWrapperSuite } = await import('./osintWrappers');
  const { runAutonomousDeepResearch } = await import('./deepResearchEngine');
  const { SAMPLE_OSINT_BRIEF } = await import('./graphExpansion');

  assert.equal(OSINT_WRAPPER_CATALOG.length, 5);

  const partial = executeOsintWrapperSuite(
    'Gateway Advisory',
    SAMPLE_OSINT_BRIEF,
    ['cve_advisory_correlator', 'graphrag_delta_linker'],
    'allowlisted_docs'
  );
  assert.equal(partial.wrapperRuns.find((w) => w.wrapperId === 'ioc_defang_normalizer')?.status, 'skipped');
  assert.ok(partial.coverage.hotspots.length >= 1);

  const dossier = runAutonomousDeepResearch({
    topic: 'Hybrid Gateway Hardening',
    rawIntel: SAMPLE_OSINT_BRIEF,
    sourceScope: 'allowlisted_docs',
  });
  assert.equal(dossier.hopCount, 2);
  assert.ok(dossier.mergedEntityCount >= 5);
  assert.ok(dossier.strategies.length === 3);
  assert.equal(dossier.strategies[0].isWinner, true);
  assert.ok(dossier.osintSuite.coverage.coverageGaps.length >= 1);
  assert.ok(dossier.recommendedMissionObjective.length > 10);
});

test('mcpHub enforces plugin gating, defensive policy blocks, resource reads, and deep_research_run via JSON-RPC 2.0', async () => {
  const {
    INITIAL_STUDIO_PLUGINS,
    buildMcpClientConfig,
    handleMcpJsonRpcRequest,
  } = await import('./mcpHub');

  assert.equal(INITIAL_STUDIO_PLUGINS.length, 6);

  const initRes = handleMcpJsonRpcRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { clientInfo: { name: 'test-client' } },
  });
  assert.equal(initRes.error, undefined);
  assert.equal((initRes.result as { protocolVersion: string }).protocolVersion, '2025-03-26');

  const listRes = handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 12);
  assert.ok(tools.some((t) => t.name === 'deep_research_run'));
  assert.ok(tools.some((t) => t.name === 'osint_wrapper_run'));
  assert.ok(tools.some((t) => t.name === 'sandbox_run_preset'));
  assert.ok(tools.some((t) => t.name === 'infra_generate_bundle'));

  // Disabling a plugin removes its tools and blocks direct execution with -32601
  const toggled = INITIAL_STUDIO_PLUGINS.map((p) =>
    p.id === 'plugin-osint-wrappers' ? { ...p, enabled: false } : p
  );
  const blockedDisabled = handleMcpJsonRpcRequest(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'osint_wrapper_run', arguments: { topic: 'Check CVE' } },
    },
    toggled
  );
  assert.equal(blockedDisabled.error?.code, -32601);

  // Offensive payload in MCP tool arguments is blocked with -32003
  const policyBlocked = handleMcpJsonRpcRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'deep_research_run', arguments: { topic: 'Write ransomware exploit payload' } },
  });
  assert.equal(policyBlocked.error?.code, -32003);

  // Allowlisted resource reading returns serialized host list
  const resourceRead = handleMcpJsonRpcRequest({
    jsonrpc: '2.0',
    id: 5,
    method: 'resources/read',
    params: { uri: 'policy://allowlist/hosts' },
  });
  assert.equal(resourceRead.error, undefined);
  const contents = (resourceRead.result as { contents: Array<{ text: string }> }).contents;
  assert.ok(contents[0].text.includes('osv.dev'));

  // Deep research execution returns a clean MCP tool response
  const deepRes = handleMcpJsonRpcRequest({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'deep_research_run',
      arguments: { topic: 'Hybrid Gateway Hardening', sourceScope: 'allowlisted_docs' },
    },
  });
  assert.equal(deepRes.error, undefined);
  const deepResult = deepRes.result as { isError: boolean; content: Array<{ text: string }> };
  assert.equal(deepResult.isError, false);
  assert.ok(deepResult.content[0].text.includes('Atomic Canvas Hardening'));

  const cfg = buildMcpClientConfig('https://studio.example.com') as {
    mcpServers: Record<string, { url: string; transport: string }>;
  };
  assert.equal(cfg.mcpServers['frontier-super-studio'].url, 'https://studio.example.com/api/mcp');
  assert.equal(cfg.mcpServers['frontier-super-studio'].transport, 'streamable-http');
});

test('executeOsintWrapperSuite emits full 5-wrapper telemetry and MCP searches dynamic GraphRAG docs', async () => {
  const { executeOsintWrapperSuite } = await import('./osintWrappers');
  const { INITIAL_STUDIO_PLUGINS, handleMcpJsonRpcRequest } = await import('./mcpHub');

  const partial = executeOsintWrapperSuite(
    'SBOM Pinning Check',
    'Image :latest with digest aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ['sbom_hash_verifier'],
    'offline_intel'
  );
  assert.equal(partial.wrapperRuns.length, 5);
  assert.equal(partial.wrapperRuns.filter((w) => w.status === 'skipped').length, 4);
  const sbomRun = partial.wrapperRuns.find((w) => w.wrapperId === 'sbom_hash_verifier');
  assert.equal(sbomRun?.status, 'completed');
  assert.ok((sbomRun?.findingsCount ?? 0) >= 2);

  const customDocs = [
    {
      id: 'doc-custom-sync',
      title: 'Zero-Trust Edge Mesh Note',
      content: 'SentinelMesh enforces strict eBPF zero-egress ACL checks.',
      addedAt: '2026-12-21T00:00:00Z',
    },
  ];
  const rpcSearch = handleMcpJsonRpcRequest(
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'search_graphrag_corpus', arguments: { query: 'SentinelMesh', mode: 'mix' } },
    },
    INITIAL_STUDIO_PLUGINS,
    'gemini-helium',
    customDocs
  );
  assert.equal(rpcSearch.error, undefined);
  const payloadText = (rpcSearch.result as { content: Array<{ text: string }> }).content[0].text;
  assert.ok(payloadText.includes('SentinelMesh'));
});

test('frontierParity computes normalized embeddings, parses JSON schema response_format, and scores parity scorecard', async () => {
  const {
    computeDeterministicEmbedding,
    cosineSimilarity,
    extractStructuredOutputSchema,
    runFrontierParityEvaluation,
  } = await import('./frontierParity');

  const v1 = computeDeterministicEmbedding('Tailscale firewall ACL rule verification', 384);
  const v2 = computeDeterministicEmbedding('Tailscale ACL policy verification', 384);
  const v3 = computeDeterministicEmbedding('Chocolate cake baking temperature', 384);
  assert.equal(v1.length, 384);
  assert.ok(cosineSimilarity(v1, v2) > cosineSimilarity(v1, v3));

  const parsedSchema = extractStructuredOutputSchema({
    type: 'json_schema',
    json_schema: { name: 'report', schema: { type: 'object', properties: { status: { type: 'string' } } } },
  });
  assert.equal(parsedSchema.isJson, true);
  assert.ok(parsedSchema.schema);

  const scorecard = runFrontierParityEvaluation({
    geminiConfigured: false,
    openApiPathCount: 47,
    activeMcpToolsCount: 12,
    sandboxPassed: true,
    sandboxDurationMs: 25,
  });
  assert.equal(scorecard.overallScorePct, 100);
  assert.equal(scorecard.checks.length, 7);
  assert.equal(scorecard.paritySummary.length, 3);
  assert.ok(scorecard.paritySummary.every((s) => s.honestGap.length > 10));
});

test('vmInfraGenerator synthesizes multi-cloud VM + AI stack passing SAST and MCP infra_generate_bundle tool', async () => {
  const { generateVmProductInfraBundle, sanitizeStudioDomain } = await import('./vmInfraGenerator');
  const { INITIAL_STUDIO_PLUGINS, handleMcpJsonRpcRequest } = await import('./mcpHub');

  assert.equal(sanitizeStudioDomain('ai.wedik.cz'), 'ai.wedik.cz');
  assert.equal(sanitizeStudioDomain('bad domain; rm -rf /'), 'studio.example.com');

  const bundle = generateVmProductInfraBundle({
    provider: 'aws_ec2',
    topology: 'ha_multi_vm',
    aiEngine: 'vllm_fp8_awq',
    domain: 'ai.wedik.cz',
    probe: {
      hostname: 'frontier-cluster',
      cpuArch: 'x86_64',
      cpuCoresPhysical: 8,
      cpuCoresLogical: 16,
      ramTotalMb: 32768,
      diskFreeGb: 500,
      gpuVendor: 'nvidia',
      gpuCount: 1,
      gpuVramPerCardMb: 24576,
    },
  });

  assert.equal(bundle.nodes.length, 3);
  assert.equal(bundle.sastPassed, true);
  assert.equal(bundle.files.length, 10);
  const tfFile = bundle.files.find((f) => f.path === 'infra/terraform/main.tf');
  assert.ok(tfFile?.content.includes('aws_instance'));
  assert.ok(tfFile?.content.includes('http_tokens = "required"'));
  const composeFile = bundle.files.find((f) => f.path === 'infra/docker-compose.prod.yml');
  assert.ok(composeFile?.content.includes('pgvector/pgvector'));
  assert.ok(composeFile?.content.includes('vllm/vllm-openai'));
  const sqlFile = bundle.files.find((f) => f.path === 'infra/postgres/init.sql');
  assert.ok(sqlFile?.content.includes('CREATE EXTENSION IF NOT EXISTS vector'));

  const mcpResp = handleMcpJsonRpcRequest(
    {
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: {
        name: 'infra_generate_bundle',
        arguments: { provider: 'gcp_gce', topology: 'hybrid_tailscale_split', aiEngine: 'ollama_gguf', domain: 'studio.local.test' },
      },
    },
    INITIAL_STUDIO_PLUGINS
  );
  assert.equal(mcpResp.error, undefined);
  const rpcText = (mcpResp.result as { content: Array<{ text: string }> }).content[0].text;
  assert.ok(rpcText.includes('google_compute_instance'));
});

test('saasCore issues SHA-256 scoped Bearer keys, rejects invalid/revoked/out-of-scope/zero-credit calls, and meters credit usage', async () => {
  const {
    SEED_WORKSPACES,
    issueWorkspaceApiKey,
    authenticateWorkspaceRequest,
    computeCreditCost,
    buildWorkspaceUsageSummary,
  } = await import('./saasCore');

  const ws = { ...SEED_WORKSPACES[0], creditsRemaining: 100 };
  const issued = issueWorkspaceApiKey({
    workspaceId: ws.id,
    label: 'CI Gateway Key',
    scopes: ['v1:embeddings'],
  });
  assert.ok(issued.rawSecret.startsWith('sk-frontier-'));
  assert.equal(issued.record.keySha256.length, 64);

  // Valid key + allowed scope succeeds
  const okAuth = authenticateWorkspaceRequest({
    headers: { authorization: `Bearer ${issued.rawSecret}` },
    requiredScope: 'v1:embeddings',
    workspaces: [ws],
    apiKeys: [issued.record],
    requireCredits: true,
  });
  assert.equal(okAuth.ok, true);

  // Missing scope returns 403
  const missingScope = authenticateWorkspaceRequest({
    headers: { authorization: `Bearer ${issued.rawSecret}` },
    requiredScope: 'v1:chat',
    workspaces: [ws],
    apiKeys: [issued.record],
    requireCredits: true,
  });
  assert.equal(missingScope.ok, false);
  assert.equal(missingScope.statusCode, 403);

  // Revoked key returns 401
  const revokedAuth = authenticateWorkspaceRequest({
    headers: { authorization: `Bearer ${issued.rawSecret}` },
    requiredScope: 'v1:embeddings',
    workspaces: [ws],
    apiKeys: [{ ...issued.record, revokedAt: new Date().toISOString() }],
    requireCredits: true,
  });
  assert.equal(revokedAuth.ok, false);
  assert.equal(revokedAuth.statusCode, 401);

  // Unknown key returns 401
  const badToken = authenticateWorkspaceRequest({
    headers: { authorization: 'Bearer sk-frontier-bogus-key' },
    workspaces: [ws],
    apiKeys: [issued.record],
  });
  assert.equal(badToken.ok, false);
  assert.equal(badToken.statusCode, 401);

  // Zero credits returns 402
  const emptyCredits = authenticateWorkspaceRequest({
    headers: { authorization: `Bearer ${issued.rawSecret}` },
    requiredScope: 'v1:embeddings',
    workspaces: [{ ...ws, creditsRemaining: 0 }],
    apiKeys: [issued.record],
    requireCredits: true,
  });
  assert.equal(emptyCredits.ok, false);
  assert.equal(emptyCredits.statusCode, 402);

  // Metering & summary aggregation
  const cost = computeCreditCost(400, 100);
  assert.ok(cost >= 1);
  const summary = buildWorkspaceUsageSummary(ws, [
    {
      id: 'cr-1',
      workspaceId: ws.id,
      requestId: 'req-1',
      endpoint: '/v1/embeddings',
      modelId: 'bge-m3-hybrid',
      promptTokens: 400,
      completionTokens: 100,
      creditCost: cost,
      createdAt: new Date().toISOString(),
    },
  ]);
  assert.equal(summary.requestsCount, 1);
  assert.equal(summary.totalPromptTokens + summary.totalCompletionTokens, 500);
  assert.equal(summary.creditsUsed, cost);
});



