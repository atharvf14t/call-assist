'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DateTime } from 'luxon';
import { toast } from 'sonner';
import {
  CalendarCheck,
  CalendarDays,
  CalendarX,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Phone,
  User,
} from 'lucide-react';
import {
  Badge,
  Dialog,
  DialogClose,
  DialogContent,
  EmptyState,
  Field,
  Input,
} from '@/components/ui/all';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fmtPhone, titleCase } from '@/lib/format';
import {
  cancelShowingAction,
  rescheduleShowingAction,
  setShowingStatusAction,
} from '@/app/actions';

export interface ShowingItem {
  id: string;
  startsAt: string;
  endsAt: string;
  status: string;
  address: string;
  leadName: string;
  leadPhone: string | null;
  leadId: string | null;
  synced: boolean;
}
type Mode = 'week' | 'month' | 'list';
const HOUR_START = 8,
  HOUR_END = 20,
  ROW = 52;

const tone = (s: string) =>
  s === 'scheduled'
    ? 'bg-accent-soft border-accent/50 text-foreground'
    : s === 'completed'
      ? 'bg-secondary border-border text-muted-foreground'
      : 'bg-destructive/5 border-destructive/30 text-muted-foreground line-through';

function Detail({ item, tz, onClose }: { item: ShowingItem; tz: string; onClose: () => void }) {
  const router = useRouter();
  const start = DateTime.fromISO(item.startsAt, { zone: tz });
  const [when, setWhen] = React.useState(start.toFormat("yyyy-LL-dd'T'HH:mm"));
  const [pending, startT] = React.useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, msg: string) =>
    startT(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(msg);
        onClose();
        router.refresh();
      } else toast.error(r.error ?? 'Failed');
    });
  const scheduled = item.status === 'scheduled';
  return (
    <DialogContent
      title={item.address}
      description={`${start.toFormat('cccc, LLL d · h:mm a')} – ${DateTime.fromISO(item.endsAt, { zone: tz }).toFormat('h:mm a')}`}
    >
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={item.status === 'scheduled' ? 'success' : 'outline'}>
            {titleCase(item.status)}
          </Badge>
          {item.synced && (
            <Badge variant="outline">
              <CalendarCheck className="mr-1 size-3" />
              On Google Calendar
            </Badge>
          )}
        </div>
        <p className="flex items-center gap-2">
          <User className="size-4 text-muted-foreground" />
          {item.leadId ? (
            <Link href={`/leads/${item.leadId}`} className="font-medium hover:text-accent">
              {item.leadName}
            </Link>
          ) : (
            item.leadName
          )}
        </p>
        {item.leadPhone && (
          <p className="flex items-center gap-2">
            <Phone className="size-4 text-muted-foreground" />
            {fmtPhone(item.leadPhone)}
          </p>
        )}
        {scheduled && (
          <>
            <Field
              label={`Reschedule (${tz})`}
              hint="The lead is notified by SMS and your calendar is updated."
            >
              <div className="flex gap-2">
                <Input
                  type="datetime-local"
                  value={when}
                  onChange={(e) => setWhen(e.target.value)}
                />
                <Button
                  disabled={pending || !when}
                  onClick={() =>
                    run(
                      () =>
                        rescheduleShowingAction(
                          item.id,
                          DateTime.fromISO(when, { zone: tz }).toUTC().toISO()!,
                        ),
                      'Showing rescheduled',
                    )
                  }
                >
                  Move
                </Button>
              </div>
            </Field>
            <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(() => setShowingStatusAction(item.id, 'completed'), 'Marked completed')
                  }
                >
                  Mark completed
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(() => setShowingStatusAction(item.id, 'no_show'), 'Marked no-show')
                  }
                >
                  No-show
                </Button>
              </div>
              <Button
                size="sm"
                variant="destructive"
                disabled={pending}
                onClick={() => {
                  if (confirm('Cancel this showing? The lead will be notified by SMS.'))
                    run(() => cancelShowingAction(item.id), 'Showing cancelled');
                }}
              >
                <CalendarX /> Cancel showing
              </Button>
            </div>
          </>
        )}
        <div className="flex justify-end">
          <DialogClose asChild>
            <Button variant="ghost">Close</Button>
          </DialogClose>
        </div>
      </div>
    </DialogContent>
  );
}

export function ShowingsView({ items, tz }: { items: ShowingItem[]; tz: string }) {
  const [mode, setMode] = React.useState<Mode>('week');
  const [cursor, setCursor] = React.useState(() => DateTime.now().setZone(tz).startOf('day'));
  const [sel, setSel] = React.useState<ShowingItem | null>(null);
  const [showCancelled, setShowCancelled] = React.useState(false);
  const vis = items.filter((i) => showCancelled || i.status !== 'cancelled');
  const dt = (iso: string) => DateTime.fromISO(iso, { zone: tz });
  const today = DateTime.now().setZone(tz).startOf('day');

  const step = (n: number) =>
    setCursor((c) => (mode === 'month' ? c.plus({ months: n }) : c.plus({ weeks: n })));
  const weekStart = cursor.minus({ days: cursor.weekday % 7 }).startOf('day'); // Sunday-first
  const weekDays = Array.from({ length: 7 }, (_, i) => weekStart.plus({ days: i }));
  const title =
    mode === 'month'
      ? cursor.toFormat('LLLL yyyy')
      : `${weekDays[0]!.toFormat('LLL d')} – ${weekDays[6]!.toFormat('LLL d, yyyy')}`;
  const upcoming = vis
    .filter((i) => dt(i.endsAt) >= DateTime.now().setZone(tz))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = vis
    .filter((i) => dt(i.endsAt) < DateTime.now().setZone(tz))
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt));

  const Chip = ({ i, compact }: { i: ShowingItem; compact?: boolean }) => (
    <button
      onClick={() => setSel(i)}
      className={cn(
        'w-full truncate rounded-md border px-1.5 py-1 text-left text-[11px] leading-tight transition hover:shadow-md',
        tone(i.status),
      )}
    >
      <b>{dt(i.startsAt).toFormat('h:mma').toLowerCase()}</b>{' '}
      {compact ? '' : <span className="opacity-80">{i.leadName} · </span>}
      {i.address}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-secondary p-1">
          {(['week', 'month', 'list'] as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium capitalize transition',
                mode === m ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {m}
            </button>
          ))}
        </div>
        {mode !== 'list' && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" aria-label="Previous" onClick={() => step(-1)}>
              <ChevronLeft />
            </Button>
            <span className="min-w-[170px] text-center text-sm font-semibold">{title}</span>
            <Button variant="outline" size="icon" aria-label="Next" onClick={() => step(1)}>
              <ChevronRight />
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCursor(today)}>
              Today
            </Button>
          </div>
        )}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={showCancelled}
            onChange={(e) => setShowCancelled(e.target.checked)}
          />{' '}
          Show cancelled
        </label>
      </div>

      {mode === 'week' && (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <div className="grid min-w-[760px] grid-cols-[56px_repeat(7,1fr)]">
            <div className="border-b" />
            {weekDays.map((d) => (
              <div
                key={d.toISODate()}
                className={cn(
                  'border-b border-l px-2 py-2 text-center',
                  d.hasSame(today, 'day') && 'bg-accent-soft/60',
                )}
              >
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  {d.toFormat('ccc')}
                </p>
                <p
                  className={cn('text-lg font-semibold', d.hasSame(today, 'day') && 'text-accent')}
                >
                  {d.day}
                </p>
              </div>
            ))}
            <div>
              {Array.from({ length: HOUR_END - HOUR_START }, (_, h) => (
                <div
                  key={h}
                  style={{ height: ROW }}
                  className="pr-2 text-right text-[11px] text-muted-foreground"
                >
                  {DateTime.fromObject({ hour: HOUR_START + h }).toFormat('h a')}
                </div>
              ))}
            </div>
            {weekDays.map((d) => {
              const day = vis.filter((i) => dt(i.startsAt).hasSame(d, 'day'));
              return (
                <div
                  key={d.toISODate()}
                  className="relative border-l"
                  style={{ height: ROW * (HOUR_END - HOUR_START) }}
                >
                  {Array.from({ length: HOUR_END - HOUR_START }, (_, h) => (
                    <div key={h} style={{ height: ROW }} className="border-t first:border-t-0" />
                  ))}
                  {day.map((i) => {
                    const s = dt(i.startsAt),
                      e = dt(i.endsAt);
                    const top = Math.max(0, (s.hour + s.minute / 60 - HOUR_START) * ROW);
                    const h = Math.max(30, (e.diff(s, 'minutes').minutes / 60) * ROW - 2);
                    return (
                      <button
                        key={i.id}
                        onClick={() => setSel(i)}
                        style={{ top, height: h }}
                        className={cn(
                          'absolute inset-x-1 overflow-hidden rounded-lg border px-2 py-1 text-left text-[11px] leading-tight shadow-sm transition hover:z-10 hover:shadow-md',
                          tone(i.status),
                        )}
                      >
                        <b className="block truncate">{i.address}</b>
                        <span className="block truncate">
                          {s.toFormat('h:mm a')} · {i.leadName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mode === 'month' &&
        (() => {
          const first = cursor.startOf('month');
          const gridStart = first.minus({ days: first.weekday % 7 });
          const days = Array.from({ length: 42 }, (_, i) => gridStart.plus({ days: i }));
          return (
            <div className="overflow-x-auto rounded-2xl border bg-card">
              <div className="grid min-w-[700px] grid-cols-7 text-xs">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <div
                    key={d}
                    className="border-b px-2 py-2 text-center font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {d}
                  </div>
                ))}
                {days.map((d) => {
                  const day = vis.filter((i) => dt(i.startsAt).hasSame(d, 'day'));
                  return (
                    <div
                      key={d.toISODate()}
                      className={cn(
                        'min-h-[104px] space-y-1 border-b border-l p-1.5',
                        d.month !== cursor.month && 'bg-secondary/30 text-muted-foreground',
                        d.hasSame(today, 'day') && 'bg-accent-soft/50',
                      )}
                    >
                      <p
                        className={cn(
                          'text-xs font-semibold',
                          d.hasSame(today, 'day') && 'text-accent',
                        )}
                      >
                        {d.day}
                      </p>
                      {day.slice(0, 3).map((i) => (
                        <Chip key={i.id} i={i} compact />
                      ))}
                      {day.length > 3 && (
                        <p className="px-1 text-[11px] text-muted-foreground">
                          +{day.length - 3} more
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

      {mode === 'list' &&
        (vis.length === 0 ? (
          <EmptyState
            icon={<CalendarDays />}
            title="No showings yet"
            body="When your assistant books a showing, it appears here and on your Google Calendar."
          />
        ) : (
          <div className="space-y-6">
            {[
              ['Upcoming', upcoming],
              ['Past', past],
            ].map(
              ([label, list]) =>
                (list as ShowingItem[]).length > 0 && (
                  <section key={label as string}>
                    <h2 className="mb-2 text-sm font-semibold text-muted-foreground">
                      {label as string}
                    </h2>
                    <div className="divide-y overflow-hidden rounded-xl border bg-card">
                      {(list as ShowingItem[]).map((i) => (
                        <button
                          key={i.id}
                          onClick={() => setSel(i)}
                          className="flex w-full flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-left transition hover:bg-secondary/50"
                        >
                          <span className="w-40 text-sm font-semibold">
                            <Clock className="mr-1.5 inline size-3.5 text-accent" />
                            {dt(i.startsAt).toFormat('ccc, LLL d · h:mm a')}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm">
                            <MapPin className="mr-1.5 inline size-3.5 text-muted-foreground" />
                            {i.address}
                          </span>
                          <span className="text-sm text-muted-foreground">{i.leadName}</span>
                          <Badge variant={i.status === 'scheduled' ? 'success' : 'outline'}>
                            {titleCase(i.status)}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  </section>
                ),
            )}
          </div>
        ))}

      <Dialog open={Boolean(sel)} onOpenChange={(o) => !o && setSel(null)}>
        {sel && <Detail key={sel.id} item={sel} tz={tz} onClose={() => setSel(null)} />}
      </Dialog>
    </div>
  );
}
