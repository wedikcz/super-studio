import { useState, useEffect, useMemo, useRef } from 'react';
import type {
  ApprovalItem,
  ArtifactDoc,
  ChatTurn,
  CircuitBreakerRecord,
  ClientClass,
  DefensiveFinding,
  HardwareProbeInput,
  MemoryBlock,
} from './lib/contracts';
import { resolveTierFromHardware } from './lib/autoProfiler';
import { computeAdaptationPolicy } from './lib/deviceAdapter';
import {
  SEED_APPROVALS,
  SEED_ARTIFACTS,
  SEED_CIRCUIT_BREAKERS,
  SEED_FINDINGS,
  SEED_MEMORY_BLOCKS,
} from './lib/seedData';
import { ChatView } from './components/ChatView';
import { CanvasView } from './components/CanvasView';
import { AutoTunerView } from './components/AutoTunerView';
import { ControlView } from './components/ControlView';
import { FilesView } from './components/FilesView';

type ViewId = 'chat' | 'canvas' | 'tuner' | 'control' | 'files';

const STORAGE_KEY = 'frontier_superstudio_state_v1';

const DEFAULT_PROBE: HardwareProbeInput = {
  hostname: 'vps-control-plane',
  cpuArch: 'x86_64',
  cpuCoresPhysical: 4,
  cpuCoresLogical: 4,
  ramTotalMb: 16384,
  diskFreeGb: 160,
  gpuVendor: 'none',
  gpuCount: 0,
  gpuVramPerCardMb: 0,
  tailscaleGpuUrl: 'http://100.64.0.42:8000',
  tailscaleWorkerVramMb: 24576,
};

function loadPersisted<T>(key: keyof PersistedState, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const val = parsed[key];
    return val !== undefined ? (val as T) : fallback;
  } catch {
    return fallback;
  }
}

interface PersistedState {
  artifacts: ArtifactDoc[];
  memoryBlocks: MemoryBlock[];
  approvals: ApprovalItem[];
  probe: HardwareProbeInput;
}

const NAV_ITEMS: Array<{ id: ViewId; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'tuner', label: 'Auto-Tuner' },
  { id: 'control', label: 'Control' },
  { id: 'files', label: 'Files' },
];

export interface SavedChatSessionSummary {
  id: string;
  workspaceId: string;
  title: string;
  updatedAt: string;
  turns: ChatTurn[];
}

export default function App() {
  const [view, setView] = useState<ViewId>('chat');
  const [activeSessionId, setActiveSessionId] = useState<string>(() => `sess-${Date.now()}`);
  const [savedSessions, setSavedSessions] = useState<SavedChatSessionSummary[]>([]);
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactDoc[]>(() => loadPersisted('artifacts', SEED_ARTIFACTS));
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>(SEED_ARTIFACTS[0].id);
  const [breakers, setBreakers] = useState<CircuitBreakerRecord[]>(SEED_CIRCUIT_BREAKERS);
  const [approvals, setApprovals] = useState<ApprovalItem[]>(() => loadPersisted('approvals', SEED_APPROVALS));
  const [findings, setFindings] = useState<DefensiveFinding[]>(SEED_FINDINGS);
  const [memoryBlocks, setMemoryBlocks] = useState<MemoryBlock[]>(() => loadPersisted('memoryBlocks', SEED_MEMORY_BLOCKS));
  const [probe, setProbe] = useState<HardwareProbeInput>(() => loadPersisted('probe', DEFAULT_PROBE));
  const [simulatedClient, setSimulatedClient] = useState<ClientClass | 'auto'>('auto');
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const sessionSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [view]);

  useEffect(() => {
    let active = true;
    fetch('/api/sessions')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; sessions?: SavedChatSessionSummary[] } | null) => {
        if (active && d?.ok && Array.isArray(d.sessions)) {
          setSavedSessions(d.sessions);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (sessionSaveTimerRef.current) window.clearTimeout(sessionSaveTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (messages.length === 0) return;
    if (sessionSaveTimerRef.current) window.clearTimeout(sessionSaveTimerRef.current);
    sessionSaveTimerRef.current = window.setTimeout(() => {
      fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          id: activeSessionId,
          workspaceId: 'ws-default',
          turns: messages,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { ok?: boolean; sessions?: SavedChatSessionSummary[] } | null) => {
          if (d?.ok && Array.isArray(d.sessions)) setSavedSessions(d.sessions);
        })
        .catch(() => {});
    }, 600);
  }, [messages, activeSessionId]);

  useEffect(() => {
    try {
      const state: PersistedState = { artifacts, memoryBlocks, approvals, probe };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota issues cleanly
    }
  }, [artifacts, memoryBlocks, approvals, probe]);

  const activeTier = useMemo(() => resolveTierFromHardware(probe), [probe]);

  const adaptationPolicy = useMemo(
    () =>
      computeAdaptationPolicy({
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        secChUaMobile: null,
        viewportWidthPx: viewportWidth,
        viewportHeightPx: typeof window !== 'undefined' ? window.innerHeight : 900,
        saveData: false,
        effectiveConnectionType: '4g',
        touchCapable: viewportWidth < 768,
        overrideClass: simulatedClient === 'auto' ? null : simulatedClient,
      }),
    [viewportWidth, simulatedClient]
  );

  const handleCreateArtifact = (doc: ArtifactDoc) => {
    setArtifacts((prev) => [doc, ...prev]);
    setSelectedArtifactId(doc.id);
  };

  const handleUpdateArtifact = (updated: ArtifactDoc) => {
    setArtifacts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  };

  const handleNewSession = () => {
    setActiveSessionId(`sess-${Date.now()}`);
    setMessages([]);
    setView('chat');
  };

  const handleRestoreSession = (session: SavedChatSessionSummary) => {
    setActiveSessionId(session.id);
    setMessages(session.turns);
  };

  const handleDeleteSession = async (id: string) => {
    try {
      const resp = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      });
      const data = (await resp.json()) as { ok?: boolean; sessions?: SavedChatSessionSummary[] };
      if (resp.ok && data.ok && Array.isArray(data.sessions)) {
        setSavedSessions(data.sessions);
      }
      if (id === activeSessionId) {
        setActiveSessionId(`sess-${Date.now()}`);
        setMessages([]);
      }
    } catch {
      // Ignore network errors cleanly
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0E14] text-[#E2E8F0]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[rgba(148,163,184,0.14)] bg-[#0B0E14]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:gap-8 sm:px-6">
          <a
            href="#chat"
            onClick={(e) => {
              e.preventDefault();
              setView('chat');
            }}
            className="font-display whitespace-nowrap shrink-0 text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg"
          >
            Frontier Super-Studio
          </a>

          <nav aria-label="Primary navigation" className="hidden items-center gap-6 md:flex">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={view === item.id ? 'page' : undefined}
                onClick={() => setView(item.id)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-1 text-sm font-medium ${
                  view === item.id
                    ? 'border-[#38BDF8] text-[#F8FAFC]'
                    : 'border-transparent text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleNewSession}
            className="whitespace-nowrap shrink-0 rounded-md bg-[#38BDF8] px-3.5 py-2 text-xs font-semibold text-[#0B0E14] transition-colors hover:bg-[#7DD3FC]"
          >
            New Session
          </button>
        </div>

        {/* Compact mobile navigation row (keeps total sticky height well under 15% of 844px mobile viewport) */}
        <nav
          aria-label="Mobile navigation"
          className="flex items-center gap-1 overflow-x-auto border-t border-[rgba(148,163,184,0.1)] px-3 py-1.5 md:hidden"
        >
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={view === item.id ? 'page' : undefined}
              onClick={() => setView(item.id)}
              className={`min-h-[36px] whitespace-nowrap shrink-0 rounded px-3 text-xs font-medium ${
                view === item.id ? 'bg-[#181F2C] text-[#7DD3FC]' : 'text-[#94A3B8]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1">
        {view === 'chat' && (
          <ChatView
            messages={messages}
            setMessages={setMessages}
            memoryBlocks={memoryBlocks}
            onCreateArtifact={handleCreateArtifact}
            onOpenCanvasWorkspace={() => setView('canvas')}
            activeTierLabel={activeTier.label}
            clientLayoutMode={adaptationPolicy.layoutMode}
            savedSessions={savedSessions}
            activeSessionId={activeSessionId}
            onRestoreSession={handleRestoreSession}
            onDeleteSession={(id) => void handleDeleteSession(id)}
          />
        )}
        {view === 'canvas' && (
          <CanvasView
            artifacts={artifacts}
            selectedId={selectedArtifactId}
            onSelectId={setSelectedArtifactId}
            onUpdateArtifact={handleUpdateArtifact}
            isMobileLayout={adaptationPolicy.clientClass === 'mobile'}
          />
        )}
        {view === 'tuner' && (
          <AutoTunerView
            probe={probe}
            setProbe={setProbe}
            simulatedClient={simulatedClient}
            setSimulatedClient={setSimulatedClient}
            realViewportWidth={viewportWidth}
          />
        )}
        {view === 'control' && (
          <ControlView
            breakers={breakers}
            setBreakers={setBreakers}
            approvals={approvals}
            setApprovals={setApprovals}
            findings={findings}
            setFindings={setFindings}
            memoryBlocks={memoryBlocks}
            setMemoryBlocks={setMemoryBlocks}
          />
        )}
        {view === 'files' && <FilesView />}
      </main>
    </div>
  );
}
