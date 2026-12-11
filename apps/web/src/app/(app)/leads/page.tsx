import Link from 'next/link';
import { Users } from 'lucide-react';
import { getContext } from '@/lib/context';
import { Card, EmptyState, PageHeader } from '@/components/ui/all';
import { ScoreBadge, StageBadge } from '@/components/app/common';
import { SimulateButton } from '@/components/app/simulate-button';
import { compactMoney, fmtPhone, timeAgo, titleCase } from '@/lib/format';
import { Kanban } from './kanban';
import { ViewToggle } from './view-toggle';

export const metadata = { title: 'Leads' };

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const { view: v } = await searchParams;
  const view = v === 'table' ? 'table' : 'kanban';
  const ctx = await getContext();
  const all = await ctx.store.select('leads', {
    where: { organization_id: ctx.org.id },
    orderBy: ['updated_at', 'desc'],
    limit: 1000,
  });
  const leads = all.filter((l) => !l.is_spam);
  const items = leads.map(
    ({ id, name, phone, stage, score, intent, budget_max, updated_at, preferred_areas }) => ({
      id,
      name,
      phone,
      stage,
      score,
      intent,
      budget_max,
      updated_at,
      preferred_areas,
    }),
  );

  return (
    <>
      <PageHeader
        title="Leads"
        description={`${leads.length} leads in your pipeline`}
        actions={
          <>
            <ViewToggle view={view} />
            {ctx.mode === 'mock' && <SimulateButton />}
          </>
        }
      />
      {leads.length === 0 ? (
        <EmptyState
          icon={<Users />}
          title="No leads yet"
          body="Every caller your assistant talks to becomes a lead, qualified and scored automatically."
        />
      ) : view === 'kanban' ? (
        <Kanban leads={items} />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b bg-secondary/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Lead</th>
                  <th className="px-4 py-3 font-medium">Stage</th>
                  <th className="px-4 py-3 font-medium">Score</th>
                  <th className="px-4 py-3 font-medium">Looking to</th>
                  <th className="px-4 py-3 font-medium">Budget</th>
                  <th className="px-4 py-3 font-medium">Areas</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {leads.map((l) => (
                  <tr key={l.id} className="transition-colors hover:bg-secondary/40">
                    <td className="px-4 py-3">
                      <Link href={`/leads/${l.id}`} className="block font-medium hover:text-accent">
                        {l.name ?? 'Unknown'}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {fmtPhone(l.phone)}
                        </span>
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <StageBadge stage={l.stage} />
                    </td>
                    <td className="px-4 py-3">
                      <ScoreBadge score={l.score} />
                    </td>
                    <td className="px-4 py-3">{l.intent ? titleCase(l.intent) : '—'}</td>
                    <td className="px-4 py-3">
                      {l.budget_max ? `≤ ${compactMoney(l.budget_max)}` : '—'}
                    </td>
                    <td className="max-w-[200px] truncate px-4 py-3 text-muted-foreground">
                      {l.preferred_areas.join(', ') || '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                      {timeAgo(l.updated_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
