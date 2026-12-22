import { useState, useRef, useEffect } from 'react';
import { Mic, MicOff, Hand, Send, AlertCircle } from 'lucide-react';

type VoiceState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'barge_in';

interface VoiceEventLog {
  seq: number;
  event: string;
  detail: string;
  at: string;
}

export function VoiceLivePanel() {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<VoiceEventLog[]>([
    {
      seq: 0,
      event: 'session_start',
      detail: 'Ready · 16 kHz PCM in / 24 kHz out · barge-in enabled',
      at: new Date().toLocaleTimeString(),
    },
  ]);
  const seqRef = useRef(0);
  const recognitionRef = useRef<unknown>(null);
  const abortRef = useRef<AbortController | null>(null);

  const pushEvent = (event: string, detail: string) => {
    seqRef.current += 1;
    setEvents((prev) => [
      { seq: seqRef.current, event, detail, at: new Date().toLocaleTimeString() },
      ...prev.slice(0, 19),
    ]);
  };

  const stopSpeech = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    const rec = recognitionRef.current as { stop?: () => void } | null;
    if (rec?.stop) {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    return () => stopSpeech();
  }, []);

  const handleBargeIn = () => {
    stopSpeech();
    setVoiceState('barge_in');
    pushEvent('barge_in', 'Active TTS interrupted immediately by user VAD trigger');
    window.setTimeout(() => setVoiceState('idle'), 900);
  };

  const handleToggleMic = () => {
    setError(null);
    if (voiceState === 'listening') {
      stopSpeech();
      setVoiceState('idle');
      pushEvent('vad_speech_end', 'Microphone listening paused');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };

    const RecCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!RecCtor) {
      setError('Browser SpeechRecognition API is unavailable here. Type a turn below to test the full-duplex loop and barge-in.');
      return;
    }

    const rec = new RecCtor();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.onresult = (ev) => {
      const last = ev.results[ev.results.length - 1];
      const text = last?.[0]?.transcript ?? '';
      setTranscript(text);
    };
    rec.onerror = (ev) => {
      setError(`Speech recognition error: ${ev.error}`);
      setVoiceState('idle');
    };
    rec.onend = () => {
      setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
    };

    recognitionRef.current = rec;
    setVoiceState('listening');
    pushEvent('vad_speech_start', 'Browser speech capture active');
    rec.start();
  };

  const handleSendVoiceTurn = async () => {
    const prompt = transcript.trim();
    if (!prompt) return;
    stopSpeech();
    setError(null);
    setVoiceState('thinking');
    pushEvent('transcript_final', prompt);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const resp = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, highThinking: false, intentHint: 'media_audio' }),
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        setError(errPayload.error || `Voice stream failed (${resp.status}).`);
        setVoiceState('idle');
        return;
      }

      setTranscript('');
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullReply = '';
      let streamErr: string | null = null;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (block.startsWith(':')) continue;
          let eventType = 'message';
          let dataRaw = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (!dataRaw) continue;
          try {
            const parsed = JSON.parse(dataRaw) as { text?: string; error?: string };
            if (eventType === 'delta' && parsed.text) {
              fullReply += parsed.text;
            } else if (eventType === 'error' && parsed.error) {
              streamErr = parsed.error;
            }
          } catch {
            // ignore malformed frame
          }
        }
      }

      if (streamErr) {
        setError(streamErr);
        setVoiceState('idle');
        return;
      }

      const reply = fullReply.replace(/[#*`]/g, '').trim().slice(0, 600);
      pushEvent('assistant_text_delta', reply.slice(0, 140) + (reply.length > 140 ? '…' : ''));

      if (typeof window !== 'undefined' && 'speechSynthesis' in window && reply) {
        setVoiceState('speaking');
        pushEvent('assistant_audio_chunk', 'Speaking streamed response via browser TTS (press Barge-In to cancel)');
        const utter = new SpeechSynthesisUtterance(reply);
        utter.onend = () => setVoiceState('idle');
        utter.onerror = () => setVoiceState('idle');
        window.speechSynthesis.speak(utter);
      } else {
        setVoiceState('idle');
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        pushEvent('stream_aborted', 'In-flight SSE stream cancelled cleanly by Barge-In');
        return;
      }
      setError(err instanceof Error ? err.message : 'Network error calling /api/chat/stream.');
      setVoiceState('idle');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[rgba(148,163,184,0.14)] pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Full-Duplex Voice Session</h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Simulates Silero VAD barge-in interruption + Faster-Whisper transcript + low-latency gemini-helium + Kokoro-style speech playback.
            </p>
          </div>
          <span className="font-mono text-xs uppercase text-[#7DD3FC]">State: {voiceState}</span>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSendVoiceTurn();
              }
            }}
            placeholder="Speak via mic or type a quick voice turn…"
            aria-label="Voice transcript input"
            className="min-h-[40px] flex-1 rounded-md border border-[rgba(148,163,184,0.2)] bg-[#0B0E14] px-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#38BDF8] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleToggleMic}
            className={`inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md border px-3.5 text-xs font-medium ${
              voiceState === 'listening'
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#7DD3FC]'
                : 'border-[rgba(148,163,184,0.2)] text-[#E2E8F0] hover:bg-[#181F2C]'
            }`}
          >
            {voiceState === 'listening' ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            <span>{voiceState === 'listening' ? 'Stop Mic' : 'Start Mic'}</span>
          </button>
          <button
            type="button"
            disabled={!transcript.trim() || voiceState === 'thinking'}
            onClick={() => void handleSendVoiceTurn()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC] disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Send Turn</span>
          </button>
          <button
            type="button"
            onClick={handleBargeIn}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 whitespace-nowrap rounded-md border border-[#D97706]/50 bg-[#D97706]/12 px-3.5 text-xs font-medium text-[#FCD34D] hover:bg-[#D97706]/20"
          >
            <Hand className="h-3.5 w-3.5" />
            <span>Barge-In</span>
          </button>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-[#DC2626]/40 bg-[#DC2626]/10 p-2.5 text-xs text-[#FCA5A5]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* VoiceFrameEnvelope Event Log */}
      <div className="overflow-x-auto rounded-lg border border-[rgba(148,163,184,0.14)] bg-[#121721]">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead>
            <tr className="border-b border-[rgba(148,163,184,0.14)] text-[#64748B]">
              <th className="px-4 py-2.5 font-medium">Seq</th>
              <th className="px-4 py-2.5 font-medium">Event</th>
              <th className="px-4 py-2.5 font-medium">Detail</th>
              <th className="px-4 py-2.5 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody>
            {events.map((ev) => (
              <tr key={ev.seq} className="border-b border-[rgba(148,163,184,0.08)] last:border-b-0">
                <td className="px-4 py-2.5 font-mono tabular-nums text-[#64748B]">#{ev.seq}</td>
                <td className="px-4 py-2.5 font-mono text-[#7DD3FC]">{ev.event}</td>
                <td className="px-4 py-2.5 text-[#CBD5E1]">{ev.detail}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#64748B]">{ev.at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
