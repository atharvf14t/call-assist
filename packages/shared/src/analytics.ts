import { DateTime } from 'luxon';
import type { Call, Lead, Organization, Showing, Stage } from './types';

export interface DashboardMetrics {
  kpis: {
    callsAnswered: number;
    leadsCaptured: number;
    showingsBooked: number;
    afterHoursCaught: number;
    avgResponseSeconds: number;
  };
  callsOverTime: { date: string; label: string; calls: number; afterHours: number }[];
  funnel: { label: string; count: number }[];
  missed: { count: number; leads: number; afterHours: number };
  revenueProtected: {
    amount: number;
    leadsFromMissed: number;
    conversionRate: number;
    dealValue: number;
  };
}

const QUALIFIED: Stage[] = ['qualified', 'showing_booked', 'showing_done', 'negotiating', 'won'];
const SHOWING: Stage[] = ['showing_booked', 'showing_done', 'negotiating', 'won'];

export function computeDashboard(input: {
  org: Organization;
  calls: Call[];
  leads: Lead[];
  showings: Showing[];
  now?: Date;
  days?: number;
}): DashboardMetrics {
  const days = input.days ?? 30;
  const now = DateTime.fromJSDate(input.now ?? new Date(), { zone: input.org.timezone });
  const since = now.minus({ days }).startOf('day');
  const calls = input.calls.filter((c) => !c.is_spam && DateTime.fromISO(c.started_at) >= since);
  const answered = calls.filter((c) => c.status !== 'ringing');
  const leadIds = new Set(answered.map((c) => c.lead_id).filter(Boolean) as string[]);
  const leads = input.leads.filter((l) => leadIds.has(l.id) && !l.is_spam);
  const showings = input.showings.filter(
    (s) => s.status !== 'cancelled' && DateTime.fromISO(s.created_at) >= since,
  );

  const buckets = new Map<string, { calls: number; afterHours: number }>();
  for (let i = days; i >= 0; i--)
    buckets.set(now.minus({ days: i }).toISODate()!, { calls: 0, afterHours: 0 });
  for (const c of answered) {
    const k = DateTime.fromISO(c.started_at, { zone: input.org.timezone }).toISODate()!;
    const b = buckets.get(k);
    if (b) {
      b.calls++;
      if (c.after_hours) b.afterHours++;
    }
  }
  const missedCalls = answered.filter((c) => c.agent_unavailable);
  const missedLeadIds = new Set(missedCalls.map((c) => c.lead_id).filter(Boolean) as string[]);
  const leadsFromMissed = leads.filter((l) => missedLeadIds.has(l.id)).length;

  return {
    kpis: {
      callsAnswered: answered.length,
      leadsCaptured: leads.length,
      showingsBooked: showings.length,
      afterHoursCaught: answered.filter((c) => c.after_hours).length,
      avgResponseSeconds: 0, // the assistant answers instantly (first word target < 1s)
    },
    callsOverTime: [...buckets.entries()].map(([date, v]) => ({
      date,
      label: DateTime.fromISO(date).toFormat('LLL d'),
      ...v,
    })),
    funnel: [
      { label: 'Calls answered', count: answered.length },
      { label: 'Leads captured', count: leads.length },
      { label: 'Qualified', count: leads.filter((l) => QUALIFIED.includes(l.stage)).length },
      { label: 'Showing booked', count: leads.filter((l) => SHOWING.includes(l.stage)).length },
      { label: 'Won', count: leads.filter((l) => l.stage === 'won').length },
    ],
    missed: {
      count: missedCalls.length,
      leads: leadsFromMissed,
      afterHours: missedCalls.filter((c) => c.after_hours).length,
    },
    revenueProtected: {
      amount: Math.round(
        leadsFromMissed * input.org.conversion_rate * input.org.estimated_deal_value,
      ),
      leadsFromMissed,
      conversionRate: input.org.conversion_rate,
      dealValue: input.org.estimated_deal_value,
    },
  };
}
