import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, CalendarCheck, Home, ListTodo, PhoneCall, Phone, Mail } from 'lucide-react';
import { getContext } from '@/lib/context';
import { repo } from '@estate/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/all';
import { OutcomeBadge, ScoreBadge, StageBadge } from '@/components/app/common';
import { fmtDateTime, fmtDuration, fmtPhone, money } from '@/lib/format';
import { LeadEditor, NotesEditor, Tasks } from './lead-editor';

export const metadata = { title: 'Lead' };

export default async function LeadDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();
  const lead = await repo.lead(ctx.store, ctx.org.id, id);
  if (!lead) notFound();
  const [calls, showings, tasks, listings] = await Promise.all([
    ctx.store.select('calls', { where: { lead_id: id }, orderBy: ['started_at', 'desc'] }),
    ctx.store.select('showings', { where: { lead_id: id }, orderBy: ['starts_at', 'desc'] }),
    ctx.store.select('lead_tasks', { where: { lead_id: id }, orderBy: ['created_at', 'desc'] }),
    ctx.store.select('listings', { where: { organization_id: ctx.org.id, status: 'active' } }),
  ]);
  const byId = new Map(listings.map((l) => [l.id, l]));
  const allListings = await ctx.store.select('listings', {
    where: { organization_id: ctx.org.id },
  });
  const addr = (lid: string | null) =>
    lid ? (allListings.find((l) => l.id === lid)?.address ?? 'Listing') : 'Showing';
  void byId;

  // Matched listings: simple, explainable scoring on the lead's stated criteria.
  const matches = listings
    .map((l) => {
      let s = 0;
      const why: string[] = [];
      if (lead.intent && (lead.intent === 'rent') === (l.listing_type === 'rent')) {
        s += 2;
      } else if (lead.intent === 'buy' || lead.intent === 'rent') return null;
      if (lead.budget_max) {
        if (l.price <= lead.budget_max) {
          s += 3;
          why.push('in budget');
        } else if (l.price <= lead.budget_max * 1.1) {
          s += 1;
          why.push('slightly over budget');
        } else return null;
      }
      if (lead.budget_min && l.price < lead.budget_min * 0.8) return null;
      if (lead.beds_needed != null && l.beds != null) {
        if (l.beds >= lead.beds_needed) {
          s += 2;
          why.push(`${l.beds} beds`);
        } else return null;
      }
      const hay = `${l.neighborhood ?? ''} ${l.city ?? ''} ${l.address}`.toLowerCase();
      if (lead.preferred_areas.some((a) => hay.includes(a.toLowerCase()))) {
        s += 3;
        why.push('preferred area');
      }
      return { l, s, why };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => b.s - a.s)
    .slice(0, 4);

  type T = {
    at: string;
    icon: React.ReactNode;
    title: string;
    body?: React.ReactNode;
    href?: string;
  };
  const timeline: T[] = [
    {
      at: lead.created_at,
      icon: <Phone className="size-4" />,
      title: 'Lead created',
      body: `Source: ${lead.source}`,
    },
    ...calls.map((c) => ({
      at: c.started_at,
      icon: <PhoneCall className="size-4" />,
      title: `Call · ${fmtDuration(c.duration_seconds)}`,
      body: (
        <>
          <OutcomeBadge outcome={c.outcome} />
          <span className="mt-1 block text-xs text-muted-foreground">{c.summary}</span>
        </>
      ),
      href: `/calls/${c.id}`,
    })),
    ...showings.map((s) => ({
      at: s.created_at,
      icon: <CalendarCheck className="size-4" />,
      title: `Showing ${s.status}`,
      body: `${addr(s.listing_id)} · ${fmtDateTime(s.starts_at, ctx.org.timezone)}`,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="space-y-6">
      <Link
        href="/leads"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All leads
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{lead.name ?? 'Unknown caller'}</h1>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Phone className="size-3.5" />
              {fmtPhone(lead.phone)}
            </span>
            {lead.email && (
              <span className="inline-flex items-center gap-1.5">
                <Mail className="size-3.5" />
                {lead.email}
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ScoreBadge score={lead.score} />
          <StageBadge stage={lead.stage} />
        </div>
      </div>
      {lead.score_reason && (
        <p className="rounded-xl border border-accent/30 bg-accent-soft px-4 py-2.5 text-sm">
          <b>Why {lead.score}:</b> {lead.score_reason}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Qualification</CardTitle>
            </CardHeader>
            <CardContent>
              <LeadEditor key={lead.updated_at} lead={lead} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="relative space-y-4 border-l pl-6">
                {timeline.map((t, i) => (
                  <li key={i} className="relative">
                    <span className="absolute -left-[37px] grid size-7 place-items-center rounded-full border bg-card text-accent">
                      {t.icon}
                    </span>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-medium">
                        {t.href ? (
                          <Link href={t.href} className="hover:text-accent">
                            {t.title}
                          </Link>
                        ) : (
                          t.title
                        )}
                      </p>
                      <span className="text-xs text-muted-foreground">
                        {fmtDateTime(t.at, ctx.org.timezone)}
                      </span>
                    </div>
                    {t.body && <div className="mt-0.5 text-sm text-muted-foreground">{t.body}</div>}
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent>
              <NotesEditor leadId={lead.id} notes={lead.notes} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ListTodo className="size-4 text-accent" /> Follow-ups
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Tasks leadId={lead.id} tasks={tasks} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Home className="size-4 text-accent" /> Matched listings
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {matches.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No active listings match yet. Add budget, bedrooms or areas to see matches.
                </p>
              )}
              {matches.map(({ l, why }) => (
                <Link
                  key={l.id}
                  href={`/listings/${l.id}`}
                  className="block rounded-lg border p-2.5 transition hover:border-accent/50 hover:bg-secondary/50"
                >
                  <p className="text-sm font-medium">{l.address}</p>
                  <p className="text-xs text-muted-foreground">
                    {money(l.price, l.listing_type === 'rent')} · {l.beds ?? '–'} bd ·{' '}
                    {l.neighborhood}
                  </p>
                  {why.length > 0 && (
                    <p className="mt-1 text-[11px] text-accent">{why.join(' · ')}</p>
                  )}
                </Link>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
