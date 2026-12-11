import { Suspense } from 'react';
import Link from 'next/link';
import { Clock, Moon, PhoneCall } from 'lucide-react';
import { getContext } from '@/lib/context';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui/all';
import { OutcomeBadge, ScoreBadge } from '@/components/app/common';
import { SimulateButton } from '@/components/app/simulate-button';
import { fmtDateTime, fmtDuration, fmtPhone } from '@/lib/format';
import { CallFilters } from './filters';

export const metadata = { title: 'Calls' };

export default async function CallsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const ctx = await getContext();
  const [calls, leads] = await Promise.all([
    ctx.store.select('calls', {
      where: { organization_id: ctx.org.id },
      orderBy: ['started_at', 'desc'],
      limit: 500,
    }),
    ctx.store.select('leads', { where: { organization_id: ctx.org.id } }),
  ]);
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const q = sp.q?.trim().toLowerCase();
  const days = sp.range && sp.range !== 'after_hours' ? Number(sp.range) : null;
  const cutoff = days ? Date.now() - days * 86_400_000 : 0;
  const rows = calls.filter((c) => {
    const lead = c.lead_id ? leadById.get(c.lead_id) : undefined;
    if (sp.outcome === 'spam' ? !c.is_spam : sp.outcome && c.outcome !== sp.outcome) return false;
    if (sp.score && lead?.score !== sp.score) return false;
    if (cutoff && new Date(c.started_at).getTime() < cutoff) return false;
    if (sp.range === 'after_hours' && !c.after_hours) return false;
    if (q) {
      const hay = [lead?.name, c.from_number, c.summary, ...(c.transcript ?? []).map((t) => t.text)]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <>
      <PageHeader
        title="Calls"
        description={`${rows.length} of ${calls.length} calls`}
        actions={ctx.mode === 'mock' ? <SimulateButton /> : undefined}
      />
      <div className="space-y-4">
        <Suspense>
          <CallFilters />
        </Suspense>
        {rows.length === 0 ? (
          <EmptyState
            icon={<PhoneCall />}
            title={calls.length ? 'No calls match these filters' : 'No calls yet'}
            body={
              calls.length
                ? 'Try clearing a filter or searching for something else.'
                : 'Calls answered by your assistant will show up here with a transcript, summary and lead score.'
            }
          />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="border-b bg-secondary/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">Caller</th>
                    <th className="px-4 py-3 font-medium">When</th>
                    <th className="px-4 py-3 font-medium">Duration</th>
                    <th className="px-4 py-3 font-medium">Outcome</th>
                    <th className="px-4 py-3 font-medium">Score</th>
                    <th className="hidden px-4 py-3 font-medium lg:table-cell">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((c) => {
                    const lead = c.lead_id ? leadById.get(c.lead_id) : undefined;
                    return (
                      <tr key={c.id} className="group transition-colors hover:bg-secondary/40">
                        <td className="px-4 py-3">
                          <Link href={`/calls/${c.id}`} className="block">
                            <span className="font-medium group-hover:text-accent">
                              {lead?.name ?? fmtPhone(c.from_number)}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {lead?.name ? fmtPhone(c.from_number) : 'Unknown caller'}
                            </span>
                          </Link>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                          {fmtDateTime(c.started_at, ctx.org.timezone)}
                          {c.after_hours && (
                            <Moon className="ml-1.5 inline size-3.5" aria-label="After hours" />
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                          <Clock className="mr-1 inline size-3.5" />
                          {c.status === 'in_progress' ? 'Live' : fmtDuration(c.duration_seconds)}
                        </td>
                        <td className="px-4 py-3">
                          {c.is_spam ? (
                            <Badge variant="outline">Spam</Badge>
                          ) : (
                            <OutcomeBadge outcome={c.outcome} />
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <ScoreBadge score={lead?.score ?? null} />
                        </td>
                        <td className="hidden max-w-[360px] truncate px-4 py-3 text-muted-foreground lg:table-cell">
                          {c.summary ?? (c.postcall_status === 'pending' ? 'Processing…' : '—')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
