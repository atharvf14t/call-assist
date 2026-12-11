import Link from 'next/link';
import {
  AlarmClockOff,
  CalendarCheck,
  Clock,
  Info,
  MoonStar,
  PhoneIncoming,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { computeDashboard, repo, usageSnapshot, monthStart } from '@estate/shared';
import { getContext } from '@/lib/context';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  Progress,
} from '@/components/ui/all';
import { CallsChart, FunnelChart } from '@/components/app/charts';
import { KpiCard, LinkRow, OutcomeBadge } from '@/components/app/common';
import { fmtDateTime, fmtDuration, fmtPhone, fmtTime, money, timeAgo } from '@/lib/format';
import { SimulateButton } from '@/components/app/simulate-button';

export const metadata = { title: 'Dashboard' };

export default async function DashboardPage() {
  const ctx = await getContext();
  const orgId = ctx.org.id;
  const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const [calls, leads, showings, usage, listings] = await Promise.all([
    ctx.store.select('calls', {
      where: { organization_id: orgId },
      gte: { started_at: since },
      orderBy: ['started_at', 'desc'],
    }),
    ctx.store.select('leads', { where: { organization_id: orgId } }),
    ctx.store.select('showings', { where: { organization_id: orgId } }),
    repo.usage(ctx.store, orgId, monthStart()),
    ctx.store.select('listings', { where: { organization_id: orgId } }),
  ]);
  const m = computeDashboard({ org: ctx.org, calls, leads, showings });
  const snap = usageSnapshot(ctx.org, usage);
  const costs = ctx.isAgencyAdmin ? await ctx.store.callCosts(orgId) : {};
  const listingById = new Map(listings.map((l) => [l.id, l]));
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const nowMs = Date.now();
  const todays = showings
    .filter(
      (s) =>
        s.status === 'scheduled' &&
        new Date(s.starts_at).getTime() >= nowMs - 3_600_000 &&
        new Date(s.starts_at).getTime() < nowMs + 36 * 3_600_000,
    )
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const recent = calls.slice(0, 7);
  const spend = ctx.isAgencyAdmin ? (usage?.cost_estimate ?? 0) : 0;

  return (
    <>
      <PageHeader
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${ctx.user.name.split(' ')[0]}`}
        description={`Here's what your AI receptionist handled for ${ctx.org.name} in the last 30 days.`}
        actions={<SimulateButton variant="accent" />}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard
          label="Calls answered"
          value={m.kpis.callsAnswered}
          hint="Every call picked up"
          icon={<PhoneIncoming />}
          tone="accent"
        />
        <KpiCard
          label="Leads captured"
          value={m.kpis.leadsCaptured}
          hint="Added to your pipeline"
          icon={<Users />}
        />
        <KpiCard
          label="Showings booked"
          value={m.kpis.showingsBooked}
          hint="On your calendar"
          icon={<CalendarCheck />}
        />
        <KpiCard
          label="After-hours calls"
          value={m.kpis.afterHoursCaught}
          hint="Caught outside business hours"
          icon={<MoonStar />}
        />
        <KpiCard
          label="Avg. response time"
          value="Instant"
          hint="Answered in under 1 second"
          icon={<Clock />}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Calls over time</CardTitle>
            <CardDescription>Last 30 days, with after-hours calls highlighted</CardDescription>
          </CardHeader>
          <CardContent>
            <CallsChart data={m.callsOverTime} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Lead funnel</CardTitle>
            <CardDescription>From first call to closed deal</CardDescription>
          </CardHeader>
          <CardContent>
            <FunnelChart data={m.funnel} />
          </CardContent>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden border-accent/30 bg-gradient-to-br from-card to-accent-soft/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlarmClockOff className="size-4 text-accent" /> Calls that would have been missed
            </CardTitle>
            <CardDescription>
              Received while you were unavailable (showing, after hours, in a meeting)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-5xl font-semibold tracking-tight">{m.missed.count}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {m.missed.afterHours} after hours · {m.missed.leads} became leads
            </p>
            <div className="mt-5 rounded-xl border bg-card/80 p-4">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <TrendingUp className="size-3.5" /> Estimated revenue protected
              </div>
              <p className="mt-1 text-3xl font-semibold text-accent">
                {money(m.revenueProtected.amount)}
              </p>
              <p className="mt-2 flex gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 size-3 shrink-0" />
                An estimate: {m.revenueProtected.leadsFromMissed} leads ×{' '}
                {(m.revenueProtected.conversionRate * 100).toFixed(1)}% conversion ×{' '}
                {money(m.revenueProtected.dealValue)} average commission/deal value.{' '}
                <Link href="/settings" className="font-medium text-accent hover:underline">
                  Edit assumptions
                </Link>
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-accent" /> AI minutes this month
            </CardTitle>
            <CardDescription>
              {snap.usedMinutes} of {snap.capMinutes} minutes used
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-4xl font-semibold tracking-tight">{snap.percent}%</p>
            <Progress
              value={snap.percent}
              className="mt-3"
              tone={
                snap.state === 'capped' ? 'danger' : snap.state === 'warning' ? 'warning' : 'accent'
              }
            />
            <p className="mt-3 text-xs text-muted-foreground">
              {snap.state === 'ok' && "You're comfortably within your plan."}
              {snap.state === 'warning' &&
                "You've passed 80%. We've let you know by text and email."}
              {snap.state === 'capped' &&
                `Cap reached: new calls are ${ctx.org.cap_fallback === 'forward' ? 'forwarded to your phone' : 'sent to voicemail'}.`}
            </p>
            {ctx.isAgencyAdmin && (
              <p className="mt-4 flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-xs">
                <Wallet className="size-3.5" /> Est. provider cost this month:{' '}
                <b>${spend.toFixed(2)}</b>{' '}
                <Badge variant="outline" className="ml-auto">
                  Agency only
                </Badge>
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Showings coming up</CardTitle>
            <CardDescription>Today and tomorrow</CardDescription>
          </CardHeader>
          <CardContent>
            {todays.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Nothing scheduled in the next day and a half.
              </p>
            ) : (
              <ul className="space-y-1">
                {todays.slice(0, 5).map((s) => {
                  const l = s.listing_id ? listingById.get(s.listing_id) : null;
                  const lead = s.lead_id ? leadById.get(s.lead_id) : null;
                  return (
                    <li key={s.id}>
                      <LinkRow href="/showings">
                        <div className="w-16 shrink-0 rounded-lg bg-accent-soft px-2 py-1.5 text-center text-xs font-semibold text-accent">
                          {fmtTime(s.starts_at, ctx.org.timezone)}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{l?.address ?? 'Showing'}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {lead?.name ?? 'Lead'} ·{' '}
                            {fmtDateTime(s.starts_at, ctx.org.timezone, 'ccc')}
                          </p>
                        </div>
                      </LinkRow>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>Recent calls</CardTitle>
            <CardDescription>The latest conversations your assistant handled</CardDescription>
          </div>
          <Link href="/calls" className="text-sm font-medium text-accent hover:underline">
            View all
          </Link>
        </CardHeader>
        <CardContent>
          {recent.length === 0 ? (
            <EmptyState
              icon={<PhoneIncoming />}
              title="No calls yet"
              body="Place a test call to your assistant, or simulate one to see how it looks."
              action={<SimulateButton />}
            />
          ) : (
            <ul className="divide-y">
              {recent.map((c) => {
                const lead = c.lead_id ? leadById.get(c.lead_id) : null;
                return (
                  <li key={c.id}>
                    <LinkRow href={`/calls/${c.id}`} className="py-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold">
                        {(lead?.name ?? '#').slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {lead?.name ?? fmtPhone(c.from_number)}{' '}
                          <span className="font-normal text-muted-foreground">
                            · {fmtDuration(c.duration_seconds)}
                          </span>
                        </p>
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {c.summary ?? 'Processing…'}
                        </p>
                      </div>
                      <div className="hidden shrink-0 text-right sm:block">
                        <OutcomeBadge outcome={c.outcome} />
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {timeAgo(c.started_at)}
                          {costs[c.id] != null ? ` · $${costs[c.id]!.toFixed(2)}` : ''}
                        </p>
                      </div>
                    </LinkRow>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
