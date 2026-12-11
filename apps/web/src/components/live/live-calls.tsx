'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import {
  Bot,
  CalendarCheck,
  CheckCircle2,
  Headphones,
  Loader2,
  MapPin,
  PhoneCall,
  PhoneForwarded,
  Radio,
  Search,
  Sparkles,
  User,
  Wallet,
  Wrench,
  CalendarSearch,
  HelpCircle,
  Clock,
  BedDouble,
  Banknote,
  ShieldCheck,
  Mail,
  Phone,
  UserCheck,
} from 'lucide-react';
import { Badge, Skeleton, EmptyState } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { SimulateButton } from '@/components/app/simulate-button';
import { useLiveFeed } from './use-live-feed';
import { deriveView, orderedFields, type CallView, type ToolActivity } from './derive';
import { fmtPhone, money } from '@/lib/format';

type FieldMeta = { label: string; icon: React.ElementType; format?: (v: unknown) => string };
const FIELD_META: Record<string, FieldMeta> = {
  name: { label: 'Name', icon: User },
  intent: {
    label: 'Looking to',
    icon: Search,
    format: (v) =>
      ({ buy: 'Buy', rent: 'Rent', sell: 'Sell', browsing: 'Browse' })[String(v)] ?? String(v),
  },
  budget_max: { label: 'Budget up to', icon: Banknote, format: (v) => money(Number(v)) },
  budget_min: { label: 'Budget from', icon: Banknote, format: (v) => money(Number(v)) },
  timeline: { label: 'Timeline', icon: Clock },
  preferred_areas: { label: 'Areas', icon: MapPin, format: (v) => (v as string[]).join(', ') },
  beds_needed: { label: 'Bedrooms', icon: BedDouble },
  financing_status: { label: 'Financing', icon: Wallet },
  has_agent: { label: 'Has an agent', icon: UserCheck, format: (v) => (v ? 'Yes' : 'No') },
  email: { label: 'Email', icon: Mail },
  phone: { label: 'Phone', icon: Phone },
};

const TOOL_ICON: Record<ToolActivity['kind'], React.ElementType> = {
  search: Search,
  details: Wrench,
  slots: CalendarSearch,
  booking: CalendarCheck,
  question: HelpCircle,
  transfer: PhoneForwarded,
  end: Radio,
  lead: UserCheck,
};

function Waveform({ speaking, ended }: { speaking: CallView['speaking']; ended: boolean }) {
  const bars = 40;
  return (
    <div className="flex h-14 items-center justify-center gap-[3px]" aria-hidden>
      {Array.from({ length: bars }).map((_, i) => {
        const active = speaking && !ended;
        const env = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.55)) * Math.abs(Math.cos(i * 0.21 + 1));
        return (
          <span
            key={i}
            className={cn(
              'w-[3px] origin-center rounded-full transition-colors duration-300',
              speaking === 'caller' ? 'bg-primary/80 dark:bg-sky-300' : 'bg-accent',
              !active && 'opacity-30',
            )}
            style={{
              height: `${Math.round(env * 52)}px`,
              transform: active ? undefined : 'scaleY(0.12)',
              animation: active
                ? `wave ${0.55 + (i % 7) * 0.09}s ease-in-out ${(i % 9) * 0.05}s infinite`
                : undefined,
            }}
          />
        );
      })}
    </div>
  );
}

function Elapsed({ since, ended, final }: { since: string; ended: boolean; final: number }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (ended) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [ended]);
  const s =
    ended && final ? final : Math.max(0, Math.round((now - new Date(since).getTime()) / 1000));
  return (
    <span className="tabular-nums">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  );
}

function TranscriptPane({ view }: { view: CallView }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const last = view.turns.at(-1);
  React.useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [view.turns.length, last?.text]);
  return (
    <div
      ref={ref}
      className="scrollbar-thin h-[420px] space-y-3 overflow-y-auto px-1 pr-2"
      aria-live="polite"
      aria-label="Live transcript"
    >
      {view.turns.length === 0 && (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> Connecting…
        </div>
      )}
      {view.turns.map((t) => {
        const ai = t.role === 'assistant';
        return (
          <div
            key={t.id}
            className={cn('flex animate-slide-in gap-2.5', !ai && 'flex-row-reverse')}
          >
            <span
              className={cn(
                'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full',
                ai ? 'bg-accent text-accent-foreground' : 'bg-primary text-primary-foreground',
              )}
            >
              {ai ? <Bot className="size-3.5" /> : <User className="size-3.5" />}
            </span>
            <div
              className={cn(
                'max-w-[82%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed',
                ai
                  ? 'rounded-tl-sm bg-secondary'
                  : 'rounded-tr-sm bg-primary text-primary-foreground',
              )}
            >
              {t.text}
              {!t.final && (
                <span className="ml-1 inline-flex gap-0.5 align-middle">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="size-1 animate-bounce rounded-full bg-current opacity-60"
                      style={{ animationDelay: `${i * 120}ms` }}
                    />
                  ))}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CallCard({ view, canTransfer }: { view: CallView; canTransfer: boolean }) {
  const { call } = view;
  const [busy, setBusy] = React.useState(false);
  const fields = orderedFields(view.fields);
  const name = (view.fields.name as string) ?? view.returning?.name ?? null;
  const live = !view.ended;
  const transfer = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/calls/${call.id}/transfer`, { method: 'POST' });
      const j = (await res.json()) as { error?: string; simulated?: boolean };
      if (!res.ok) throw new Error(j.error ?? 'Transfer failed');
      toast.success(
        j.simulated
          ? 'Transfer requested (simulated in demo mode)'
          : 'Connecting the caller to your phone…',
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Transfer failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div
        className={cn(
          'relative overflow-hidden px-5 py-4 text-primary-foreground sm:px-6',
          live ? 'bg-primary dark:bg-[#0f2a4d]' : 'bg-primary/90 dark:bg-[#12233f]',
        )}
      >
        <div className="pointer-events-none absolute -right-10 -top-16 size-56 rounded-full bg-accent/20 blur-3xl" />
        <div className="relative flex flex-wrap items-center gap-4">
          <div className="relative">
            <span
              className={cn(
                'grid size-12 place-items-center rounded-full bg-white/10 text-lg font-semibold',
                live && 'pulse-ring',
              )}
            >
              {name ? name.slice(0, 1) : <PhoneCall className="size-5" />}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-lg font-semibold">{name ?? fmtPhone(call.from_number)}</p>
              {view.returning && (
                <Badge className="border-white/20 bg-white/10 text-white">Returning lead</Badge>
              )}
              {live ? (
                <Badge className="gap-1.5 border-transparent bg-accent text-accent-foreground">
                  <span className="size-1.5 animate-pulse rounded-full bg-accent-foreground" /> LIVE
                </Badge>
              ) : (
                <Badge className="border-white/20 bg-white/10 text-white">
                  {view.transferred ? 'Transferred' : 'Ended'}
                </Badge>
              )}
            </div>
            <p className="text-sm text-white/70">
              {fmtPhone(call.from_number)} ·{' '}
              <Elapsed since={call.started_at} ended={view.ended} final={call.duration_seconds} /> ·
              answered instantly by AI
            </p>
          </div>
          {live && canTransfer && (
            <Button variant="accent" onClick={transfer} disabled={busy} className="shadow-lg">
              {busy ? <Loader2 className="animate-spin" /> : <PhoneForwarded />} Take over /
              transfer
            </Button>
          )}
        </div>
        <div className="relative mt-3">
          <Waveform speaking={view.speaking} ended={view.ended} />
        </div>
      </div>

      <div className="grid gap-0 lg:grid-cols-[1fr_320px]">
        <div className="border-b p-4 sm:p-5 lg:border-b-0 lg:border-r">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Headphones className="size-4 text-accent" /> Live transcript
            </h3>
            {view.speaking && (
              <span className="text-xs text-muted-foreground">
                {view.speaking === 'assistant' ? 'Assistant speaking…' : 'Caller speaking…'}
              </span>
            )}
          </div>
          <TranscriptPane view={view} />
        </div>
        <div className="space-y-5 p-4 sm:p-5">
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="size-4 text-accent" /> Captured so far
            </h3>
            {fields.length === 0 ? (
              <p className="text-sm text-muted-foreground">Listening for details…</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {fields.map(([k, v]) => {
                  const meta: FieldMeta = FIELD_META[k] ?? { label: k, icon: User };
                  const Icon = meta.icon;
                  return (
                    <span
                      key={`${k}-${JSON.stringify(v)}`}
                      className="animate-chip-in inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-3 py-1.5 text-xs"
                    >
                      <Icon className="size-3.5 text-accent" />
                      <span className="text-muted-foreground">{meta.label}</span>
                      <b className="font-semibold">{meta.format ? meta.format(v) : String(v)}</b>
                    </span>
                  );
                })}
              </div>
            )}
          </section>
          {view.showing && (
            <section className="animate-slide-in rounded-xl border border-accent/40 bg-accent-soft/60 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-accent">
                <CalendarCheck className="size-4" /> Showing booked
              </p>
              <p className="mt-1 text-sm font-medium">{view.showing.address}</p>
              <p className="text-xs text-muted-foreground">
                {view.showing.name} · {view.showing.when}
              </p>
            </section>
          )}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <Wrench className="size-4 text-accent" /> Assistant activity
            </h3>
            <ul className="space-y-2">
              {view.tools.length === 0 && (
                <li className="text-sm text-muted-foreground">Nothing yet.</li>
              )}
              {view.tools.slice(-6).map((t) => {
                const Icon = TOOL_ICON[t.kind];
                return (
                  <li key={t.id} className="flex animate-slide-in items-start gap-2.5 text-sm">
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-secondary">
                      <Icon className="size-3.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-medium leading-tight">{t.label}</p>
                      {t.detail && (
                        <p className="truncate text-xs text-muted-foreground">{t.detail}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
          {view.ended && (
            <section className="rounded-xl border bg-secondary/50 p-3">
              {view.postcallDone && call.summary ? (
                <>
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    <CheckCircle2 className="size-4 text-accent" /> Summary ready
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {call.summary}
                  </p>
                  <Link
                    href={`/calls/${call.id}`}
                    className="mt-2 inline-block text-xs font-semibold text-accent hover:underline"
                  >
                    Open call details →
                  </Link>
                </>
              ) : (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Summarising and scoring the lead…
                </p>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function LiveCalls({
  orgId,
  mode,
  canTransfer,
  isMock,
}: {
  orgId: string;
  mode: 'mock' | 'supabase';
  canTransfer: boolean;
  isMock: boolean;
}) {
  const feed = useLiveFeed(orgId, mode);
  const params = useSearchParams();
  const focus = params.get('call');
  const [, force] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    const t = setInterval(force, 1000); // refreshes the "speaking" indicator + elapsed timers
    return () => clearInterval(t);
  }, []);

  const views = Object.values(feed.calls)
    .map((c) => deriveView(c, feed.events[c.id] ?? []))
    .sort(
      (a, b) =>
        Number(!a.ended) - Number(!b.ended) || b.call.started_at.localeCompare(a.call.started_at),
    )
    // hide finished calls after a few minutes unless focused
    .filter(
      (v) =>
        !v.ended ||
        v.call.id === focus ||
        Date.now() - new Date(v.call.ended_at ?? v.call.started_at).getTime() < 4 * 60_000,
    );
  const active = views.filter((v) => !v.ended);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span
          className={cn(
            'inline-flex items-center gap-2 rounded-full border px-3 py-1',
            active.length ? 'border-accent/40 bg-accent-soft text-accent' : 'text-muted-foreground',
          )}
        >
          <span
            className={cn(
              'size-2 rounded-full',
              active.length ? 'animate-pulse bg-accent' : 'bg-muted-foreground/40',
            )}
          />
          {active.length
            ? `${active.length} call${active.length > 1 ? 's' : ''} in progress`
            : 'No calls in progress'}
        </span>
        <span className="text-xs text-muted-foreground">
          <ShieldCheck className="mr-1 inline size-3.5" />
          {feed.transport === 'realtime'
            ? 'Streaming via Supabase Realtime'
            : feed.transport === 'sse'
              ? 'Streaming (demo feed)'
              : 'Connecting…'}
        </span>
      </div>

      {!feed.ready && <Skeleton className="h-[560px] w-full rounded-2xl" />}
      {feed.ready && views.length === 0 && (
        <EmptyState
          icon={<Radio />}
          title="Waiting for the next call"
          body={
            isMock
              ? 'When a call comes in, you will see the live transcript, captured lead details and assistant actions here. Start a simulated call to see it in action.'
              : 'When a call comes in on your number, the live transcript streams here in real time.'
          }
          action={<SimulateButton variant="accent" />}
        />
      )}
      {views.map((v) => (
        <CallCard key={v.call.id} view={v} canTransfer={canTransfer} />
      ))}
    </div>
  );
}
