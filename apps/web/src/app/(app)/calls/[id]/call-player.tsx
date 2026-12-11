'use client';
import * as React from 'react';
import { Bot, Pause, Play, User } from 'lucide-react';
import type { TranscriptTurn } from '@estate/shared';
import { cn } from '@/lib/utils';
import { fmtDuration } from '@/lib/format';

const SPEEDS = [1, 1.5, 2];

/** Audio player whose transcript highlights and auto-scrolls with playback; click a line to seek. */
export function CallPlayer({
  src,
  transcript,
  durationSeconds,
}: {
  src: string | null;
  transcript: TranscriptTurn[];
  durationSeconds: number;
}) {
  const audio = React.useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [dur, setDur] = React.useState(durationSeconds);
  const [rate, setRate] = React.useState(1);
  const [failed, setFailed] = React.useState(false);
  const listRef = React.useRef<HTMLDivElement>(null);
  const turns = transcript.filter((t) => t.role !== 'system');
  // Active = last turn whose start <= current playback position
  let active = -1;
  turns.forEach((t, i) => {
    if (t.t / 1000 <= time + 0.15) active = i;
  });

  React.useEffect(() => {
    if (!playing) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active, playing]);

  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => setFailed(true));
    else a.pause();
  };
  const seek = (s: number) => {
    const a = audio.current;
    if (a && src) {
      a.currentTime = Math.max(0, s);
      setTime(a.currentTime);
    }
  };

  return (
    <div className="space-y-4">
      {src && !failed ? (
        <div className="flex items-center gap-3 rounded-xl border bg-secondary/40 p-3">
          <audio
            ref={audio}
            src={src}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={() => setFailed(true)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) =>
              Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)
            }
          />
          <button
            onClick={toggle}
            aria-label={playing ? 'Pause' : 'Play'}
            className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-accent-foreground shadow transition-transform hover:scale-105"
          >
            {playing ? <Pause className="size-4" /> : <Play className="size-4 translate-x-px" />}
          </button>
          <span className="w-10 text-xs tabular-nums text-muted-foreground">
            {fmtDuration(Math.floor(time))}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(1, dur)}
            step={0.1}
            value={Math.min(time, dur)}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Seek"
            className="h-1.5 flex-1 cursor-pointer accent-emerald-500"
          />
          <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
            {fmtDuration(Math.floor(dur))}
          </span>
          <button
            onClick={() => {
              const n = SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length]!;
              setRate(n);
              if (audio.current) audio.current.playbackRate = n;
            }}
            className="rounded-md border px-2 py-1 text-xs font-medium tabular-nums hover:bg-secondary"
            aria-label="Playback speed"
          >
            {rate}×
          </button>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">
          {failed ? 'The recording could not be loaded.' : 'No recording for this call.'}
        </p>
      )}
      <div ref={listRef} className="scrollbar-thin max-h-[520px] space-y-2 overflow-y-auto pr-1">
        {turns.length === 0 && (
          <p className="text-sm text-muted-foreground">No transcript was captured for this call.</p>
        )}
        {turns.map((t, i) => {
          const ai = t.role === 'assistant';
          return (
            <button
              key={i}
              data-i={i}
              onClick={() => seek(t.t / 1000)}
              className={cn(
                'flex w-full gap-3 rounded-xl border border-transparent px-3 py-2 text-left transition-colors hover:bg-secondary/60',
                i === active && playing && 'border-accent/40 bg-accent-soft',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full',
                  ai ? 'bg-accent text-accent-foreground' : 'bg-primary text-primary-foreground',
                )}
              >
                {ai ? <Bot className="size-3" /> : <User className="size-3" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="mb-0.5 block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {ai ? 'Assistant' : 'Caller'} · {fmtDuration(Math.floor(t.t / 1000))}
                </span>
                <span
                  className={cn(
                    'text-sm leading-relaxed',
                    i === active && playing && 'font-medium',
                  )}
                >
                  {t.text}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
