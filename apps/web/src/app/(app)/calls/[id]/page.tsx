import * as React from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ArrowLeft,
  Calendar,
  Clock,
  Home,
  Mail,
  MessageCircleQuestion,
  Phone,
  Smile,
  Sparkles,
} from 'lucide-react';
import { repo } from '@estate/shared';
import { getContext } from '@/lib/context';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui/all';
import { OutcomeBadge, ScoreBadge, StageBadge } from '@/components/app/common';
import { fmtDateTime, fmtDuration, fmtPhone, money, titleCase } from '@/lib/format';
import { CallPlayer } from './call-player';
import { CallActions } from './call-actions';

export const metadata = { title: 'Call details' };

export default async function CallDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();
  const call = await repo.call(ctx.store, id);
  if (!call || call.organization_id !== ctx.org.id) notFound();
  const [lead, showings, questions, listings] = await Promise.all([
    call.lead_id ? repo.lead(ctx.store, ctx.org.id, call.lead_id) : null,
    ctx.store.select('showings', { where: { call_id: call.id } }),
    ctx.store.select('open_questions', { where: { call_id: call.id } }),
    ctx.store.select('listings', { where: { organization_id: ctx.org.id } }),
  ]);
  const listingById = new Map(listings.map((l) => [l.id, l]));
  const x = call.extracted_data as Record<string, unknown>;
  const rows: [string, string | null][] = [
    ['Intent', lead?.intent ? titleCase(lead.intent) : null],
    [
      'Budget',
      lead?.budget_max
        ? `${lead.budget_min ? money(lead.budget_min) + ' – ' : 'Up to '}${money(lead.budget_max)}`
        : null,
    ],
    ['Timeline', lead?.timeline ?? null],
    ['Areas', lead?.preferred_areas?.length ? lead.preferred_areas.join(', ') : null],
    ['Bedrooms', lead?.beds_needed != null ? String(lead.beds_needed) : null],
    ['Financing', lead?.financing_status ?? null],
    ['Has an agent', lead?.has_agent == null ? null : lead.has_agent ? 'Yes' : 'No'],
  ];
  const recording = call.recording_url ? `/api/recording/${call.id}` : null;

  return (
    <div className="space-y-6">
      <Link
        href="/calls"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All calls
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {lead?.name ?? fmtPhone(call.from_number)}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Phone className="size-3.5" />
              {fmtPhone(call.from_number)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="size-3.5" />
              {fmtDateTime(call.started_at, ctx.org.timezone, 'ccc, LLL d · h:mm a')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5" />
              {fmtDuration(call.duration_seconds)}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {call.is_spam ? (
            <Badge variant="outline">Spam</Badge>
          ) : (
            <OutcomeBadge outcome={call.outcome} />
          )}
          <ScoreBadge score={lead?.score ?? null} />
          {call.sentiment && (
            <Badge variant="outline">
              <Smile className="mr-1 size-3" />
              {titleCase(call.sentiment)}
            </Badge>
          )}
        </div>
      </div>
      <CallActions
        callId={call.id}
        leadId={lead?.id ?? null}
        leadName={lead?.name ?? null}
        isSpam={call.is_spam}
      />

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Recording &amp; transcript</CardTitle>
          </CardHeader>
          <CardContent>
            <CallPlayer
              src={recording}
              transcript={call.transcript}
              durationSeconds={call.duration_seconds}
            />
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="size-4 text-accent" /> Summary
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {call.summary ? (
                <p className="leading-relaxed">{call.summary}</p>
              ) : (
                <p className="text-muted-foreground">
                  {call.postcall_status === 'failed'
                    ? 'Summary generation failed.'
                    : 'Still processing…'}
                </p>
              )}
              {lead?.score_reason && (
                <p className="rounded-lg bg-secondary/60 p-2.5 text-xs">
                  <b>Score:</b> {lead.score_reason}
                </p>
              )}
              {typeof x.next_action === 'string' && x.next_action && (
                <p className="rounded-lg border border-accent/30 bg-accent-soft p-2.5 text-xs">
                  <b>Next action:</b> {x.next_action}
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Extracted lead details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[110px_1fr] gap-y-2 text-sm">
                {rows.map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className={v ? 'font-medium' : 'text-muted-foreground'}>{v ?? '—'}</dd>
                  </React.Fragment>
                ))}
                {lead?.email && (
                  <>
                    <dt className="text-muted-foreground">Email</dt>
                    <dd className="font-medium">
                      <Mail className="mr-1 inline size-3.5" />
                      {lead.email}
                    </dd>
                  </>
                )}
              </dl>
              {lead && (
                <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                  Pipeline stage <StageBadge stage={lead.stage} />
                </div>
              )}
            </CardContent>
          </Card>

          {showings.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Showing booked</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {showings.map((s) => (
                  <div key={s.id} className="flex items-start gap-2">
                    <Home className="mt-0.5 size-4 text-accent" />
                    <div>
                      <p className="font-medium">
                        {s.listing_id ? listingById.get(s.listing_id)?.address : 'Showing'}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {fmtDateTime(s.starts_at, ctx.org.timezone, 'ccc, LLL d · h:mm a')} ·{' '}
                        {titleCase(s.status)}
                      </p>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {questions.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Open questions to follow up</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {questions.map((q) => (
                  <div key={q.id} className="flex gap-2">
                    <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-warning" />
                    <span>{q.question}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {ctx.isAgencyAdmin && call.estimated_cost != null && (
            <p className="px-1 text-xs text-muted-foreground">
              Estimated cost (agency only): <b>${call.estimated_cost.toFixed(3)}</b>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
