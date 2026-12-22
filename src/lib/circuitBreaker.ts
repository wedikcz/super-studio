import type { CircuitBreakerRecord } from './contracts';

/**
 * Pure state transitions for the async Circuit Breaker registry.
 * Mirrors services/gateway/circuit_breaker.py semantics.
 */
export function recordWorkerFailure(
  record: CircuitBreakerRecord,
  errorMessage: string,
  nowIso: string = new Date().toISOString()
): CircuitBreakerRecord {
  const nextFailures = record.consecutiveFailures + 1;
  const shouldOpen = record.state === 'half_open' || nextFailures >= record.failureThreshold;
  return {
    ...record,
    consecutiveFailures: nextFailures,
    state: shouldOpen ? 'open' : record.state,
    lastError: errorMessage,
    latencyMs: null,
    queueDepth: shouldOpen && record.nodeLocation === 'tailscale_gpu' ? record.queueDepth + 1 : record.queueDepth,
    lastStateChangeAt: shouldOpen && record.state !== 'open' ? nowIso : record.lastStateChangeAt,
  };
}

export function recordWorkerSuccess(
  record: CircuitBreakerRecord,
  latencyMs: number,
  nowIso: string = new Date().toISOString()
): CircuitBreakerRecord {
  return {
    ...record,
    consecutiveFailures: 0,
    state: 'closed',
    lastError: null,
    latencyMs,
    queueDepth: 0,
    lastStateChangeAt: record.state !== 'closed' ? nowIso : record.lastStateChangeAt,
  };
}

export function attemptHalfOpenProbe(
  record: CircuitBreakerRecord,
  nowIso: string = new Date().toISOString()
): CircuitBreakerRecord {
  if (record.state !== 'open') {
    return record;
  }
  return {
    ...record,
    state: 'half_open',
    lastStateChangeAt: nowIso,
  };
}

export function summarizeClusterHealth(
  records: CircuitBreakerRecord[]
): 'healthy' | 'degraded' | 'critical' {
  const localCriticalOpen = records.some(
    (r) =>
      r.nodeLocation === 'vps_local' &&
      (r.worker === 'llm_fast' || r.worker === 'mcp_hub' || r.worker === 'graphrag') &&
      r.state === 'open'
  );
  if (localCriticalOpen) {
    return 'critical';
  }
  if (records.some((r) => r.state === 'open' || r.state === 'half_open')) {
    return 'degraded';
  }
  return 'healthy';
}
