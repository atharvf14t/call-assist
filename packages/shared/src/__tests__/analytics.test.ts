import { describe, expect, it } from 'vitest';
import { computeDashboard } from '../analytics';
import { buildSeed } from '../seed';

describe('seed + dashboard analytics', () => {
  const seed = buildSeed(new Date('2026-12-10T18:00:00Z'));
  it('matches the requested demo data volumes', () => {
    expect(seed.listings).toHaveLength(12);
    expect(seed.leads).toHaveLength(15);
    expect(seed.calls).toHaveLength(30);
    expect(seed.showings).toHaveLength(8);
    expect(new Set(seed.leads.map((l) => l.stage)).size).toBe(7);
  });
  it('computes KPIs, funnel and the revenue estimate from stated assumptions', () => {
    const m = computeDashboard({
      ...seed,
      org: seed.organization,
      now: new Date('2026-12-10T18:00:00Z'),
    });
    expect(m.kpis.callsAnswered).toBeGreaterThan(20);
    expect(m.kpis.avgResponseSeconds).toBe(0);
    expect(m.funnel[0]!.count).toBeGreaterThanOrEqual(m.funnel[1]!.count);
    expect(m.revenueProtected.amount).toBe(
      Math.round(m.revenueProtected.leadsFromMissed * 0.04 * 12500),
    );
    expect(m.callsOverTime).toHaveLength(31);
  });
});
