import { useState, useRef, useEffect } from 'react';
import { Mic2, Play, Square, AlertCircle } from 'lucide-react';
import {
  buildSamplePodcastScript,
  estimatePodcastDurationSeconds,
  type PodcastScript,
} from '../lib/reasoning';

export function PodcastStudioPanel() {
  const [topic, setTopic] = useState('Zero-trust hybrid split AI architecture & circuit breaker failover');
  const [hostA, setHostA] = useState('Alex');
  const [hostB, setHostB] = useState('Maya');
  const [sourceNotes, setSourceNotes] = useState('');
  const [script, setScript] = useState<PodcastScript>(() =>
    buildSamplePodcastScript('Zero-trust hybrid split AI architecture')
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playingTurn, setPlayingTurn] = useState<number | null>(null);
  const cancelRef = useRef(false);

  const stopPlayback = () => {
    cancelRef.current = true;
    setPlayingTurn(null);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  useEffect(() => {
    return () => stopPlayback();
  }, []);

  const handleGenerate = async () => {
    const trimmed = topic.trim();
    if (!trimmed || loading) return;
    stopPlayback();
    setLoading(true);
    setError(null);

    try {
      const resp = await fetch('/api/notebooklm/script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: trimmed, sourceNotes, hostA, hostB }),
      });
      const data = (await resp.json()) as {
        title?: string;
        turns?: Array<{ speakerId: string; text: string; pauseAfterMs: number }>;
        error?: string;
      };
      if (!resp.ok || data.error || !data.turns) {
        setError(data.error || `Request failed (${resp.status}).`);
        return;
      }

      const formattedTurns = data.turns.map((t, idx) => {
        const isA = t.speakerId === 'host_a' || idx % 2 === 0;
        return {
          turnIndex: idx,
          speakerId: (isA ? 'host_a' : 'host_b') as 'host_a' | 'host_b',
          speakerName: isA ? hostA : hostB,
          text: t.text,
          pauseAfterMs: Math.min(2000, Math.max(150, t.pauseAfterMs || 250)),
        };
      });

      setScript({
        title: data.title || `Audio Overview: ${trimmed}`,
        topic: trimmed,
        turns: formattedTurns,
        estimatedSeconds: estimatePodcastDurationSeconds(formattedTurns),
        source: 'gemini',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Network error calling /api/notebooklm/script.');
    } finally {
      setLoading(false);
    }
  };

  const handlePlayScript = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setError('Browser Web Speech API is unavailable in this environment.');
      return;
    }
    stopPlayback();
    cancelRef.current = false;
    setError(null);

    const voices = window.speechSynthesis.getVoices();
    const speakTurn = (idx: number) => {
      if (cancelRef.current || idx >= script.turns.length) {
        setPlayingTurn(null);
        return;
      }
      const turn = script.turns[idx];
      setPlayingTurn(idx);
      const utter = new SpeechSynthesisUtterance(turn.text);
      utter.rate = 1.02;
      utter.pitch = turn.speakerId === 'host_a' ? 0.96 : 1.08;
      if (voices.length >= 2) {
        utter.voice = turn.speakerId === 'host_a' ? voices[0] : voices[1];
      }
      utter.onend = () => {
        window.setTimeout(() => speakTurn(idx + 1), turn.pauseAfterMs);
      };
      utter.onerror = () => {
        setPlayingTurn(null);
      };
      window.speechSynthesis.speak(utter);
    };

    speakTurn(0);
  };

  const handleLoadSample = () => {
    stopPlayback();
    setError(null);
    setScript(buildSamplePodcastScript(topic.trim() || 'Frontier Super-Studio'));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <label className="flex flex-col gap-1 text-xs text-[#94A3B8] sm:col-span-6">
            <span>Podcast topic</span>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC] focus:border-[#38BDF8] focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[#94A3B8] sm:col-span-3">
            <span>Host A</span>
            <input
              type="text"
              value={hostA}
              onChange={(e) => setHostA(e.target.value)}
              className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[#94A3B8] sm:col-span-3">
            <span>Host B</span>
            <input
              type="text"
              value={hostB}
              onChange={(e) => setHostB(e.target.value)}
              className="min-h-[38px] rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC]"
            />
          </label>
        </div>

        <label className="mt-3 flex flex-col gap-1 text-xs text-[#94A3B8]">
          <span>Optional source notes / document excerpt</span>
          <textarea
            rows={2}
            value={sourceNotes}
            onChange={(e) => setSourceNotes(e.target.value)}
            placeholder="Paste architecture notes, RFC excerpts, or audit summaries…"
            className="resize-none rounded border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] p-2.5 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
        </label>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {playingTurn === null ? (
              <button
                type="button"
                onClick={handlePlayScript}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-md border border-[rgba(148,163,184,0.2)] px-3.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#181F2C]"
              >
                <Play className="h-3.5 w-3.5" />
                Play Dialogue (Browser TTS)
              </button>
            ) : (
              <button
                type="button"
                onClick={stopPlayback}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-md border border-[#DC2626]/50 bg-[#DC2626]/15 px-3.5 text-xs font-medium text-[#FCA5A5]"
              >
                <Square className="h-3.5 w-3.5" />
                Stop Playback
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadSample}
              className="min-h-[38px] rounded-md border border-[rgba(148,163,184,0.2)] px-3.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#181F2C]"
            >
              Load Sample Script
            </button>
            <button
              type="button"
              disabled={loading || !topic.trim()}
              onClick={() => void handleGenerate()}
              className="inline-flex min-h-[38px] items-center gap-2 rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
            >
              <Mic2 className="h-3.5 w-3.5" />
              <span>{loading ? 'Synthesizing…' : 'Generate Script'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Script Transcript */}
      <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(148,163,184,0.14)] px-4 py-3 text-xs">
          <span className="font-semibold text-[#F8FAFC]">{script.title}</span>
          <span className="font-mono tabular-nums text-[#94A3B8]">
            {script.turns.length} turns · ~{script.estimatedSeconds}s · {script.source === 'gemini' ? 'gemini-helium' : 'sample'}
          </span>
        </div>
        <div className="divide-y divide-[rgba(148,163,184,0.08)]">
          {script.turns.map((turn, idx) => (
            <div
              key={turn.turnIndex}
              className={`p-4 transition-colors ${
                playingTurn === idx ? 'bg-[#38BDF8]/10' : ''
              }`}
            >
              <div className="flex items-center gap-2 text-xs">
                <span className={turn.speakerId === 'host_a' ? 'font-semibold text-[#7DD3FC]' : 'font-semibold text-[#86EFAC]'}>
                  {turn.speakerName}
                </span>
                <span aria-hidden="true" className="text-[#64748B]">·</span>
                <span className="font-mono tabular-nums text-[#64748B]">
                  Turn {idx + 1} · pause {turn.pauseAfterMs}ms
                </span>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#E2E8F0]">{turn.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
