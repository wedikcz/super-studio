import crypto from 'node:crypto';

export type WorkspacePlanTier = 'free' | 'starter' | 'pro' | 'team' | 'enterprise';
export type ApiKeyScope = 'v1:chat' | 'v1:embeddings' | 'v1:messages' | 'mcp:read' | 'mcp:write' | 'infra:read';

export interface WorkspaceAccount {
  id: string;
  slug: string;
  name: string;
  planTier: WorkspacePlanTier;
  monthlyCreditLimit: number;
  creditsRemaining: number;
  createdAt: string;
}

export interface ScopedApiKeyRecord {
  id: string;
  workspaceId: string;
  label: string;
  keyPrefix: string;
  keySha256: string;
  scopes: ApiKeyScope[];
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CreditLedgerEntry {
  id: string;
  workspaceId: string;
  requestId: string;
  endpoint: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  creditCost: number;
  createdAt: string;
}

export const PLAN_LIMITS_CREDITS: Record<WorkspacePlanTier, number> = {
  free: 5_000,
  starter: 25_000,
  pro: 150_000,
  team: 500_000,
  enterprise: 2_500_000,
};

export const SEED_WORKSPACES: WorkspaceAccount[] = [
  {
    id: 'ws-default',
    slug: 'frontier-prod',
    name: 'Frontier Production Workspace',
    planTier: 'pro',
    monthlyCreditLimit: PLAN_LIMITS_CREDITS.pro,
    creditsRemaining: PLAN_LIMITS_CREDITS.pro,
    createdAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'ws-sec-sandbox',
    slug: 'sec-audit-lab',
    name: 'Defensive Security Audit Lab',
    planTier: 'team',
    monthlyCreditLimit: PLAN_LIMITS_CREDITS.team,
    creditsRemaining: PLAN_LIMITS_CREDITS.team,
    createdAt: '2026-12-20T00:00:00.000Z',
  },
];

export function hashApiKeySha256(rawSecret: string): string {
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest('hex');
}

export function issueWorkspaceApiKey(options: {
  workspaceId: string;
  label: string;
  scopes?: ApiKeyScope[];
}): { rawSecret: string; record: ScopedApiKeyRecord } {
  const randomHex = crypto.randomBytes(24).toString('hex');
  const rawSecret = `sk-frontier-${randomHex}`;
  const keyPrefix = rawSecret.slice(0, 18);
  const scopes: ApiKeyScope[] =
    options.scopes && options.scopes.length > 0
      ? options.scopes
      : ['v1:chat', 'v1:embeddings', 'v1:messages', 'mcp:read', 'infra:read'];

  const record: ScopedApiKeyRecord = {
    id: `key-${crypto.randomBytes(6).toString('hex')}`,
    workspaceId: options.workspaceId,
    label: options.label.trim().slice(0, 80) || 'Gateway Client Key',
    keyPrefix,
    keySha256: hashApiKeySha256(rawSecret),
    scopes,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date().toISOString(),
  };

  return { rawSecret, record };
}

export function extractBearerOrApiKey(headers: Record<string, string | string[] | undefined>): string | null {
  const auth = typeof headers.authorization === 'string' ? headers.authorization : '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const xApiKey = typeof headers['x-api-key'] === 'string' ? headers['x-api-key'].trim() : '';
  if (xApiKey) return xApiKey;
  return null;
}

export interface AuthResolution {
  ok: boolean;
  statusCode?: number;
  errorCode?: string;
  errorMessage?: string;
  workspace: WorkspaceAccount;
  matchedKey?: ScopedApiKeyRecord;
}

export function authenticateWorkspaceRequest(options: {
  headers: Record<string, string | string[] | undefined>;
  requiredScope?: ApiKeyScope;
  workspaces: WorkspaceAccount[];
  apiKeys: ScopedApiKeyRecord[];
  requireCredits?: boolean;
}): AuthResolution {
  const defaultWs = options.workspaces[0] ?? SEED_WORKSPACES[0];
  const rawToken = extractBearerOrApiKey(options.headers);
  const requestedWsId = typeof options.headers['x-workspace-id'] === 'string' ? options.headers['x-workspace-id'].trim() : '';

  if (rawToken) {
    const hashed = hashApiKeySha256(rawToken);
    const keyRecord = options.apiKeys.find((k) => k.keySha256 === hashed);
    if (!keyRecord) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: 'INVALID_API_KEY',
        errorMessage: 'Provided Frontier API key was not recognized.',
        workspace: defaultWs,
      };
    }
    if (keyRecord.revokedAt) {
      return {
        ok: false,
        statusCode: 401,
        errorCode: 'REVOKED_API_KEY',
        errorMessage: `API key ${keyRecord.keyPrefix}... has been revoked.`,
        workspace: defaultWs,
      };
    }
    if (options.requiredScope && !keyRecord.scopes.includes(options.requiredScope)) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'INSUFFICIENT_SCOPE',
        errorMessage: `API key lacks required scope "${options.requiredScope}".`,
        workspace: defaultWs,
      };
    }
    const ws = options.workspaces.find((w) => w.id === keyRecord.workspaceId) ?? defaultWs;
    if (options.requireCredits && ws.creditsRemaining <= 0) {
      return {
        ok: false,
        statusCode: 402,
        errorCode: 'INSUFFICIENT_CREDITS',
        errorMessage: `Workspace "${ws.name}" has exhausted its monthly credit quota (${ws.monthlyCreditLimit}). Upgrade tier or top up credits.`,
        workspace: ws,
      };
    }
    return { ok: true, workspace: ws, matchedKey: keyRecord };
  }

  const ws = (requestedWsId ? options.workspaces.find((w) => w.id === requestedWsId || w.slug === requestedWsId) : undefined) ?? defaultWs;
  if (options.requireCredits && ws.creditsRemaining <= 0) {
    return {
      ok: false,
      statusCode: 402,
      errorCode: 'INSUFFICIENT_CREDITS',
      errorMessage: `Workspace "${ws.name}" has exhausted its credit quota.`,
      workspace: ws,
    };
  }
  return { ok: true, workspace: ws };
}

export function computeCreditCost(promptTokens: number, completionTokens: number): number {
  const total = Math.max(1, Math.floor(promptTokens) + Math.floor(completionTokens) * 2);
  return Math.max(1, Math.ceil(total / 25));
}

export interface WorkspaceUsageSummary {
  workspaceId: string;
  planTier: WorkspacePlanTier;
  monthlyCreditLimit: number;
  creditsRemaining: number;
  creditsUsed: number;
  requestsCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
}

export function buildWorkspaceUsageSummary(
  workspace: WorkspaceAccount,
  ledger: CreditLedgerEntry[]
): WorkspaceUsageSummary {
  const entries = ledger.filter((e) => e.workspaceId === workspace.id);
  const creditsUsed = entries.reduce((sum, e) => sum + e.creditCost, 0);
  const totalPromptTokens = entries.reduce((sum, e) => sum + e.promptTokens, 0);
  const totalCompletionTokens = entries.reduce((sum, e) => sum + e.completionTokens, 0);
  return {
    workspaceId: workspace.id,
    planTier: workspace.planTier,
    monthlyCreditLimit: workspace.monthlyCreditLimit,
    creditsRemaining: workspace.creditsRemaining,
    creditsUsed,
    requestsCount: entries.length,
    totalPromptTokens,
    totalCompletionTokens,
  };
}
