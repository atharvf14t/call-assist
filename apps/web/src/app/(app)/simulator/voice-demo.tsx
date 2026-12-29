'use client';
import * as React from 'react';
import {
  Bot,
  CalendarCheck,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  User,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, Card } from '@/components/ui/all';
import { cn } from '@/lib/utils';

interface Trace {
  tool: string;
  args: unknown;
  result: unknown;
}
interface Msg {
  role: 'assistant' | 'caller';
  text: string;
  trace?: Trace[];
}
type Status = 'idle' | 'connecting' | 'live' | 'ending' | 'ended';

const parse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

export function VoiceDemo({ available, orgName }: { available: boolean; orgName: string }) {
  const [status, setStatus] = React.useState<Status>('idle');
  const [error, setError] = React.useState<string | null>(null);
  const [msgs, setMsgs] = React.useState<Msg[]>([]);
  const [muted, setMuted] = React.useState(false);
  const [booked, setBooked] = React.useState(0);
  const [info, setInfo] = React.useState<{ model: string; voice: string } | null>(null);
  const [working, setWorking] = React.useState<string | null>(null);

  const peer = React.useRef<RTCPeerConnection | null>(null);
  const events = React.useRef<RTCDataChannel | null>(null);
  const mic = React.useRef<MediaStream | null>(null);
  const audio = React.useRef<HTMLAudioElement>(null);
  const demoId = React.useRef<string | null>(null);
  const pending = React.useRef<Set<string>>(new Set());
  const closeTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const endTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const finalized = React.useRef(false);
  const end = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [msgs, working]);

  const cleanup = React.useCallback((finalStatus: Status = 'ended') => {
    clearTimeout(closeTimer.current);
    clearTimeout(endTimer.current);
    mic.current?.getTracks().forEach((t) => t.stop());
    mic.current = null;
    const ev = events.current;
    events.current = null;
    try {
      ev?.close();
    } catch {
      /* closed */
    }
    peer.current?.close();
    peer.current = null;
    if (audio.current) audio.current.srcObject = null;
    pending.current.clear();
    if (demoId.current) {
      void fetch(`/api/voice-demo/session?id=${demoId.current}`, { method: 'DELETE' }).catch(
        () => undefined,
      );
      demoId.current = null;
    }
    setWorking(null);
    setMuted(false);
    setStatus(finalStatus);
  }, []);
  React.useEffect(() => {
    return () => {
      cleanup('idle');
    };
  }, [cleanup]);

  const addText = (role: Msg['role'], delta: string) =>
    setMsgs((m) => {
      const last = m[m.length - 1];
      if (last && last.role === role && !last.trace) {
        return [...m.slice(0, -1), { ...last, text: last.text + delta }];
      }
      return [...m, { role, text: delta }];
    });

  const sendEvent = (obj: Record<string, unknown>) => {
    const ch = events.current;
    if (ch && ch.readyState === 'open') ch.send(JSON.stringify(obj));
  };

  const runTool = async (callId: string, name: string, args: string) => {
    setWorking(name);
    let output = JSON.stringify({ error: 'tool_failed' });
    let result: unknown = { error: 'tool_failed' };
    try {
      const res = await fetch('/api/voice-demo/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ demoId: demoId.current, name, args }),
      });
      const j = (await res.json()) as {
        output?: string;
        result?: unknown;
        state?: { showings: number; ended: boolean } | null;
      };
      if (j.output) output = j.output;
      result = j.result ?? parse(output);
      if (j.state) {
        setBooked(j.state.showings);
        if (j.state.ended) {
          // Let the goodbye finish playing, then hang up like a real call would.
          clearTimeout(endTimer.current);
          endTimer.current = setTimeout(() => stop(), 7000);
        }
      }
    } catch {
      /* fall through with the failure output so the assistant can recover */
    }
    setMsgs((m) => [
      ...m,
      { role: 'assistant', text: '', trace: [{ tool: name, args: parse(args), result }] },
    ]);
    setWorking(null);
    sendEvent({
      type: 'response.item.create',
      item: { type: 'function_call_output', call_id: callId, output },
    });
    pending.current.delete(callId);
    // Resume the backend only once every outstanding call has a result.
    if (pending.current.size === 0) sendEvent({ type: 'response.create' });
  };

  const onEvent = (raw: string) => {
    let e: {
      type?: string;
      delta?: string;
      error?: { code?: string; message?: string };
      event?: {
        type?: string;
        item?: { type?: string; call_id?: string; name?: string; arguments?: string };
      };
    };
    try {
      e = JSON.parse(raw);
    } catch {
      return;
    }
    switch (e.type) {
      case 'session.started':
        setStatus('live');
        break;
      case 'session.input_transcript.delta':
        if (e.delta) addText('caller', String(e.delta));
        break;
      case 'session.output_transcript.delta':
        if (e.delta) addText('assistant', String(e.delta));
        break;
      case 'response.event': {
        const it = e.event?.item;
        if (
          e.event?.type === 'response.output_item.done' &&
          it?.type === 'function_call' &&
          it.call_id &&
          it.name &&
          !pending.current.has(it.call_id)
        ) {
          pending.current.add(it.call_id);
          void runTool(it.call_id, it.name, it.arguments ?? '{}');
        }
        break;
      }
      case 'session.closed':
        finalized.current = true;
        cleanup('ended');
        break;
      case 'error':
        setError(`${e.error?.code ?? 'error'}: ${e.error?.message ?? 'Unknown error'}`);
        break;
      default:
        break;
    }
  };

  const start = async () => {
    setError(null);
    setMsgs([]);
    setBooked(0);
    setInfo(null);
    finalized.current = false;
    setStatus('connecting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      mic.current = stream;
      const pc = new RTCPeerConnection();
      peer.current = pc;
      pc.addEventListener('track', (ev) => {
        if (!audio.current) return;
        audio.current.srcObject = new MediaStream([ev.track]);
        audio.current
          .play()
          .catch(() => setError('Click the play button on the audio bar to hear the assistant.'));
      });
      stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
      const dc = pc.createDataChannel('oai-events');
      events.current = dc;
      dc.addEventListener('message', (ev) => onEvent(String(ev.data)));
      dc.addEventListener('close', (ev) => {
        if (ev.target !== events.current) return;
        if (!finalized.current) {
          setError((x) => x ?? 'The connection dropped.');
          cleanup('ended');
        }
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (pc.iceGatheringState !== 'complete') {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(
            () => reject(new Error('Timed out gathering network candidates')),
            10_000,
          );
          const check = () => {
            if (pc.iceGatheringState !== 'complete') return;
            clearTimeout(t);
            pc.removeEventListener('icegatheringstatechange', check);
            resolve();
          };
          pc.addEventListener('icegatheringstatechange', check);
          check();
        });
      }
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error('Could not create a connection offer');
      const res = await fetch('/api/voice-demo/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp }),
      });
      const j = (await res.json()) as {
        error?: string;
        demoId?: string;
        sdp?: string;
        model?: string;
        voice?: string;
      };
      if (!res.ok || !j.sdp || !j.demoId)
        throw new Error(j.error ?? 'Could not start the voice session');
      demoId.current = j.demoId;
      setInfo({ model: j.model ?? '', voice: j.voice ?? '' });
      await pc.setRemoteDescription({ type: 'answer', sdp: j.sdp });
      // 'live' is set when session.started arrives on the data channel.
    } catch (e) {
      const denied = e instanceof DOMException && e.name === 'NotAllowedError';
      setError(
        denied
          ? 'Microphone access was blocked. Allow it in your browser and try again.'
          : e instanceof Error
            ? e.message
            : 'Something went wrong',
      );
      cleanup('idle');
    }
  };

  function stop() {
    const ch = events.current;
    if (!ch || ch.readyState !== 'open') return cleanup('ended');
    setStatus('ending');
    // Keep the connection up until session.closed so pending speech and usage drain.
    sendEvent({ type: 'session.close' });
    closeTimer.current = setTimeout(() => cleanup('ended'), 15_000);
  }

  const toggleMute = () => {
    const next = !muted;
    mic.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };

  const live = status === 'live' || status === 'ending';

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <Card className="flex h-[640px] flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="grid size-8 place-items-center rounded-full bg-accent text-accent-foreground">
              <Bot className="size-4" />
            </span>
            {orgName} assistant
            {status === 'live' && <Badge variant="outline">On a call</Badge>}
            {status === 'connecting' && <Badge variant="outline">Connecting…</Badge>}
            {status === 'ending' && <Badge variant="outline">Hanging up…</Badge>}
            {status === 'ended' && <Badge variant="outline">Call ended</Badge>}
          </div>
          <div className="flex gap-2">
            {live && (
              <Button variant="ghost" size="sm" onClick={toggleMute} disabled={status === 'ending'}>
                {muted ? <MicOff /> : <Mic />} {muted ? 'Unmute' : 'Mute'}
              </Button>
            )}
            {live ? (
              <Button variant="destructive" size="sm" onClick={stop} disabled={status === 'ending'}>
                <PhoneOff /> End call
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => void start()}
                disabled={!available || status === 'connecting'}
              >
                {status === 'connecting' ? <Loader2 className="animate-spin" /> : <PhoneCall />}
                {status === 'ended' ? 'Call again' : 'Start conversation'}
              </Button>
            )}
          </div>
        </div>

        <div className="scrollbar-thin flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
          {msgs.length === 0 && (
            <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">
              <div className="max-w-xs space-y-2">
                <Headphones className="mx-auto size-8" />
                <p className="font-medium text-foreground">
                  {available
                    ? 'Click “Start conversation”, then just talk.'
                    : 'Voice demo is not set up yet.'}
                </p>
                <p>
                  {available
                    ? 'Speak naturally, like a phone call. You can interrupt it at any time. Wear headphones to avoid echo.'
                    : 'Add OPENAI_API_KEY to your .env file and restart the web server to enable it.'}
                </p>
              </div>
            </div>
          )}
          {msgs.map((m, i) => (
            <div
              key={i}
              className={cn(
                'flex animate-slide-in gap-2.5',
                m.role === 'caller' && 'flex-row-reverse',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full',
                  m.role === 'assistant'
                    ? 'bg-accent text-accent-foreground'
                    : 'bg-primary text-primary-foreground',
                )}
              >
                {m.role === 'assistant' ? (
                  <Bot className="size-3.5" />
                ) : (
                  <User className="size-3.5" />
                )}
              </span>
              <div className="max-w-[80%] space-y-1.5">
                {m.trace?.map((t, j) => (
                  <details
                    key={j}
                    className="rounded-lg border bg-secondary/40 px-2.5 py-1.5 text-xs"
                  >
                    <summary className="cursor-pointer select-none font-medium text-muted-foreground">
                      <Wrench className="mr-1.5 inline size-3" />
                      {t.tool.replace(/_/g, ' ')}
                    </summary>
                    <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">
                      {JSON.stringify({ args: t.args, result: t.result }, null, 2)}
                    </pre>
                  </details>
                ))}
                {m.text && (
                  <div
                    className={cn(
                      'rounded-2xl px-3.5 py-2 text-sm leading-relaxed',
                      m.role === 'assistant'
                        ? 'rounded-tl-sm bg-secondary'
                        : 'rounded-tr-sm bg-primary text-primary-foreground',
                    )}
                  >
                    {m.text}
                  </div>
                )}
              </div>
            </div>
          ))}
          {working && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Running {working.replace(/_/g, ' ')}…
            </div>
          )}
          <div ref={end} />
        </div>

        {error && (
          <div
            role="alert"
            className="border-t bg-destructive/10 px-4 py-2 text-xs text-destructive"
          >
            {error}
          </div>
        )}
        <audio ref={audio} autoPlay className="hidden" />
      </Card>

      <div className="space-y-4">
        <Card className="space-y-2 p-4 text-xs leading-relaxed">
          <p className="text-sm font-semibold">Try saying</p>
          {[
            "Hi, I'm looking to buy a home around $600k.",
            'Is 42 Maple Street still available? Does it allow pets?',
            'Can I see it this week?',
            'I want to speak to a real person.',
          ].map((s) => (
            <p key={s} className="rounded-lg border px-3 py-2 text-muted-foreground">
              “{s}”
            </p>
          ))}
        </Card>
        {booked > 0 && (
          <Card className="flex items-center gap-2 border-accent/40 bg-accent-soft p-3 text-sm font-medium">
            <CalendarCheck className="size-4 text-accent" /> {booked} showing booked in this call
          </Card>
        )}
        <Card className="p-4 text-xs leading-relaxed text-muted-foreground">
          {info && (
            <p className="mb-2 font-medium text-foreground">
              {info.model} · voice “{info.voice}”
            </p>
          )}
          <p>
            Same assistant prompt, voice and tools as a real call, but the audio goes through your
            browser instead of a phone line.
          </p>
          <p className="mt-2">
            Tool calls run against your real listings and calendar, so bookings made here are real.
            Phone-line audio sounds more compressed than this demo.
          </p>
        </Card>
      </div>
    </div>
  );
}
