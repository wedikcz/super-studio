import fs from 'node:fs';
import path from 'node:path';
import type { ApprovalItem, ChatTurn, MemoryBlock } from '../src/lib/contracts.ts';
import type { ExpandedEdge, ExpandedEntity } from '../src/lib/graphExpansion.ts';
import type { GraphRagDoc } from '../src/lib/graphRag.ts';
import type { StudioPluginModule } from '../src/lib/mcpHub.ts';
import type { WorkspaceFile } from '../src/lib/workspaceTree.ts';
import type { CreditLedgerEntry, ScopedApiKeyRecord, WorkspaceAccount } from '../src/lib/saasCore.ts';

export interface PersistentStudioState {
  version: number;
  updatedAt: string;
  workspaces: WorkspaceAccount[];
  apiKeys: ScopedApiKeyRecord[];
  creditLedger: CreditLedgerEntry[];
  graphDocs: GraphRagDoc[];
  graphEntities: ExpandedEntity[];
  graphEdges: ExpandedEdge[];
  memoryBlocks: MemoryBlock[];
  approvals: ApprovalItem[];
  plugins: StudioPluginModule[];
  canvasFiles: WorkspaceFile[];
  chatSessions: Array<{
    id: string;
    workspaceId: string;
    title: string;
    updatedAt: string;
    turns: ChatTurn[];
  }>;
}

const DATA_DIR = path.resolve(process.cwd(), '.frontier-data');
const STATE_FILE = path.join(DATA_DIR, 'studio-state.json');

export function loadStudioState(defaults: PersistentStudioState): PersistentStudioState {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return defaults;
    }
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistentStudioState>;
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
      workspaces: Array.isArray(parsed.workspaces) && parsed.workspaces.length > 0 ? parsed.workspaces : defaults.workspaces,
      apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : defaults.apiKeys,
      creditLedger: Array.isArray(parsed.creditLedger) ? parsed.creditLedger : defaults.creditLedger,
      graphDocs: Array.isArray(parsed.graphDocs) && parsed.graphDocs.length > 0 ? parsed.graphDocs : defaults.graphDocs,
      graphEntities: Array.isArray(parsed.graphEntities) ? parsed.graphEntities : defaults.graphEntities,
      graphEdges: Array.isArray(parsed.graphEdges) ? parsed.graphEdges : defaults.graphEdges,
      memoryBlocks: Array.isArray(parsed.memoryBlocks) && parsed.memoryBlocks.length > 0 ? parsed.memoryBlocks : defaults.memoryBlocks,
      approvals: Array.isArray(parsed.approvals) && parsed.approvals.length > 0 ? parsed.approvals : defaults.approvals,
      plugins: Array.isArray(parsed.plugins) && parsed.plugins.length > 0 ? parsed.plugins : defaults.plugins,
      canvasFiles: Array.isArray(parsed.canvasFiles) && parsed.canvasFiles.length > 0 ? parsed.canvasFiles : defaults.canvasFiles,
      chatSessions: Array.isArray(parsed.chatSessions) ? parsed.chatSessions : defaults.chatSessions,
    };
  } catch {
    return defaults;
  }
}

export function saveStudioState(state: PersistentStudioState): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${STATE_FILE}.${process.pid}.tmp`;
    const nextState: PersistentStudioState = {
      ...state,
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch {
    // Non-fatal fallback if read-only container filesystem prevents writing
  }
}
