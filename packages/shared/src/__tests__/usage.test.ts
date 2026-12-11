import { describe, expect, it } from 'vitest';
import { decideAdmission, estimateCost, recordCallUsage, usageSnapshot } from '../usage';
import { repo } from '../store';
import { monthStart } from '../util';
import { makeApp } from './helpers';

const rates = { telephonyPerMin: 0.01, voicePerMin: 0.1, analysisPerCall: 0.02 };

describe('estimateCost', () => {
  it('rounds telephony up to started minutes and bills voice per second', () => {
    const c = estimateCost(90, rates);
    expect(c.telephony).toBeCloseTo(0.02);
    expect(c.voice).toBeCloseTo(0.15);
    expect(c.analysis).toBeCloseTo(0.02);
    expect(c.total).toBeCloseTo(0.19);
  });
  it('charges no voice/analysis for calls the AI did not handle', () => {
    expect(estimateCost(120, rates, { aiHandled: false })).toMatchObject({ voice: 0, analysis: 0 });
  });
});

describe('usageSnapshot', () => {
  it('reports ok / warning / capped states', () => {
    const org = { monthly_minute_cap: 100 };
    expect(usageSnapshot(org, { seconds_used: 60 * 50 }).state).toBe('ok');
    expect(usageSnapshot(org, { seconds_used: 60 * 80 }).state).toBe('warning');
    expect(usageSnapshot(org, { seconds_used: 60 * 120 })).toMatchObject({
      state: 'capped',
      percent: 100,
    });
  });
});

describe('decideAdmission + recordCallUsage', () => {
  it('routes calls to the AI under the cap, then falls back at 100%', async () => {
    const { app, store, orgId } = await makeApp();
    const org = (await repo.org(store, orgId))!;
    const cfg = (await repo.config(store, orgId))!;
    const now = new Date('2026-12-10T16:00:00Z'); // Thursday 10:00 Chicago (open)
    await store.update('organizations', { id: orgId }, { monthly_minute_cap: 10 });
    await store.update('usage_monthly', { organization_id: orgId }, { seconds_used: 0 });
    await store.remove('usage_monthly', { organization_id: orgId });
    const base = {
      store,
      org: { ...org, monthly_minute_cap: 10 },
      cfg,
      maxDailySpendUsd: 100,
      now,
    };
    expect((await decideAdmission(base)).mode).toBe('ai');
    await recordCallUsage({
      svc: app.svc,
      org: { ...org, monthly_minute_cap: 10 },
      durationSeconds: 601,
      cost: estimateCost(601, rates),
      maxDailySpendUsd: 100,
      now,
    });
    const capped = await decideAdmission(base);
    expect(capped).toMatchObject({ mode: 'forward', reason: 'cap_reached' });
    const vm = await decideAdmission({ ...base, org: { ...base.org, cap_fallback: 'voicemail' } });
    expect(vm.mode).toBe('voicemail');
  });

  it('notifies the owner once at 80% and once at 100%', async () => {
    const { app, store, orgId } = await makeApp();
    const org = { ...(await repo.org(store, orgId))!, monthly_minute_cap: 10 };
    await store.remove('usage_monthly', { organization_id: orgId });
    const now = new Date('2026-12-10T16:00:00Z');
    const kinds = async () =>
      (
        await store.select('notifications', {
          where: { organization_id: orgId, channel: 'in_app' },
        })
      ).map((n) => n.kind);
    const call = (s: number) =>
      recordCallUsage({
        svc: app.svc,
        org,
        durationSeconds: s,
        cost: estimateCost(s, rates),
        maxDailySpendUsd: 1000,
        now,
      });
    await call(300);
    expect(await kinds()).not.toContain('usage_80');
    await call(200); // 500s of 600s = 83%
    await call(10);
    expect((await kinds()).filter((k) => k === 'usage_80')).toHaveLength(1);
    await call(200); // over 100%
    await call(60);
    expect((await kinds()).filter((k) => k === 'usage_cap_reached')).toHaveLength(1);
    const row = await repo.usage(store, orgId, monthStart(now));
    expect(row).toMatchObject({ warned_80: true, cap_hit: true });
  });

  it('trips the daily spend kill switch, forwards calls, and alerts the agency admin once', async () => {
    const { app, store, orgId } = await makeApp();
    const org = (await repo.org(store, orgId))!;
    const cfg = (await repo.config(store, orgId))!;
    await store.remove('usage_monthly', { organization_id: orgId });
    const now = new Date('2026-12-10T16:00:00Z');
    const agency = { phone: '+15125550999', email: 'admin@agency.example' };
    const record = (cost: number) =>
      recordCallUsage({
        svc: app.svc,
        org,
        durationSeconds: 60,
        cost: { telephony: 0, voice: 0, analysis: 0, total: cost },
        maxDailySpendUsd: 5,
        agencyAdmin: agency,
        now,
      });
    expect((await record(2)).killSwitchTripped).toBe(false);
    expect((await decideAdmission({ store, org, cfg, maxDailySpendUsd: 5, now })).mode).toBe('ai');
    expect((await record(3.5)).killSwitchTripped).toBe(true);
    await record(1);
    const adm = await decideAdmission({ store, org, cfg, maxDailySpendUsd: 5, now });
    expect(adm).toMatchObject({ mode: 'forward', reason: 'kill_switch' });
    const sms = (app.svc.sms as unknown as { sent: { to: string }[] }).sent.filter(
      (m) => m.to === agency.phone,
    );
    expect(sms).toHaveLength(1);
  });

  it('forwards after hours when configured', async () => {
    const { store, orgId } = await makeApp();
    const org = (await repo.org(store, orgId))!;
    const cfg = { ...(await repo.config(store, orgId))!, after_hours_behavior: 'forward' as const };
    const sunday = new Date('2026-12-13T18:00:00Z');
    expect(
      await decideAdmission({ store, org, cfg, maxDailySpendUsd: 100, now: sunday }),
    ).toMatchObject({ mode: 'forward', reason: 'after_hours_forward' });
  });
});
