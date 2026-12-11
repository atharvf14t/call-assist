'use client';
import * as React from 'react';
import { Bot, CalendarCheck, Loader2, RotateCcw, Send, User, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, Card, Input } from '@/components/ui/all';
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
const SUGGESTIONS = [
  "Hi, I'm looking to buy a home around $600k.",
  'Is 42 Maple Street still available?',
  'Does it allow pets?',
  'Can I see it this week?',
  'I want to speak to a real person.',
];

export function SimulatorChat({ mock, orgName }: { mock: boolean; orgName: string }) {
  const [sessionId, setSessionId] = React.useState(() => crypto.randomUUID());
  const [msgs, setMsgs] = React.useState<Msg[]>([]);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [ended, setEnded] = React.useState(false);
  const [booked, setBooked] = React.useState(0);
  const end = React.useRef<HTMLDivElement>(null);

  const call = React.useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch('/api/simulator/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, ...payload }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? 'Request failed');
      return j as {
        opening?: string;
        text?: string;
        trace?: Trace[];
        ended?: boolean;
        state?: { showings: number };
      };
    },
    [sessionId],
  );

  React.useEffect(() => {
    let cancelled = false;
    setMsgs([]);
    setEnded(false);
    setBooked(0);
    call({})
      .then((j) => {
        if (!cancelled && j.opening) setMsgs([{ role: 'assistant', text: j.opening }]);
      })
      .catch((e) => !cancelled && setMsgs([{ role: 'assistant', text: `⚠️ ${e.message}` }]));
    return () => {
      cancelled = true;
    };
  }, [call]);
  React.useEffect(
    () => end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }),
    [msgs, busy],
  );

  const send = async (t: string) => {
    if (!t.trim() || busy || ended) return;
    setText('');
    setMsgs((m) => [...m, { role: 'caller', text: t }]);
    setBusy(true);
    try {
      const j = await call({ message: t });
      setMsgs((m) => [...m, { role: 'assistant', text: j.text ?? '', trace: j.trace }]);
      if (j.ended) setEnded(true);
      if (j.state) setBooked(j.state.showings);
    } catch (e) {
      setMsgs((m) => [
        ...m,
        {
          role: 'assistant',
          text: `⚠️ ${e instanceof Error ? e.message : 'Something went wrong'}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <Card className="flex h-[640px] flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="grid size-8 place-items-center rounded-full bg-accent text-accent-foreground">
              <Bot className="size-4" />
            </span>
            {orgName} assistant {ended && <Badge variant="outline">Call ended</Badge>}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setSessionId(crypto.randomUUID())}>
            <RotateCcw /> New conversation
          </Button>
        </div>
        <div className="scrollbar-thin flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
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
              <div className={cn('max-w-[80%] space-y-1.5')}>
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
              </div>
            </div>
          ))}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Assistant is thinking…
            </div>
          )}
          <div ref={end} />
        </div>
        <form
          className="flex gap-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              ended ? 'The call has ended. Start a new conversation.' : 'Type what the caller says…'
            }
            disabled={busy || ended}
            aria-label="Caller message"
          />
          <Button type="submit" disabled={busy || ended || !text.trim()}>
            <Send /> Send
          </Button>
        </form>
      </Card>

      <div className="space-y-4">
        <Card className="space-y-2 p-4">
          <p className="text-sm font-semibold">Try saying</p>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              disabled={busy || ended}
              onClick={() => void send(s)}
              className="block w-full rounded-lg border px-3 py-2 text-left text-xs transition hover:border-accent/50 hover:bg-secondary/60 disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </Card>
        {booked > 0 && (
          <Card className="flex items-center gap-2 border-accent/40 bg-accent-soft p-3 text-sm font-medium">
            <CalendarCheck className="size-4 text-accent" /> {booked} showing booked in this chat
          </Card>
        )}
        <Card className="p-4 text-xs leading-relaxed text-muted-foreground">
          <p>
            {mock
              ? 'Demo mode: replies come from a rule-based stand-in, but tools run for real.'
              : 'Replies come from your configured text model.'}
          </p>
          <p className="mt-2">
            Tool calls run against your real listings and calendar, so bookings made here are real.
            Use <b>Simulate incoming call</b> to see the full voice pipeline on the Live page.
          </p>
        </Card>
      </div>
    </div>
  );
}
