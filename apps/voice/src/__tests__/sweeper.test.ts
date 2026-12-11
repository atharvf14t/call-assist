import { repo } from '@estate/shared';
import { describe, expect, it } from 'vitest';
import { sweepOnce } from '../sweeper';
import { DEMO_ORG_ID, testContext } from './helpers';

describe('sweeper', () => {
  it('analyses completed calls whose post-call never ran, and closes orphaned in-progress calls', async () => {
    const ctx = await testContext();
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const stuck = await ctx.store.insert('calls', {
      organization_id: DEMO_ORG_ID,
      from_number: '+13125550777',
      started_at: old,
      ended_at: old,
      duration_seconds: 60,
      status: 'completed',
      postcall_status: 'pending',
      transcript: [{ role: 'caller', text: 'Hi, I want to see a house', t: 0 }],
      extracted_data: {},
    });
    const orphan = await ctx.store.insert('calls', {
      organization_id: DEMO_ORG_ID,
      from_number: '+13125550778',
      started_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      status: 'in_progress',
      transcript: [],
      extracted_data: {},
    });
    const r = await sweepOnce(ctx);
    expect(r.analysed).toBeGreaterThanOrEqual(1);
    expect(r.closed).toBe(1);
    expect((await repo.call(ctx.store, stuck.id))!.postcall_status).toBe('done');
    expect((await repo.call(ctx.store, orphan.id))!).toMatchObject({ status: 'completed' });
  });

  it('sends showing reminders and does not repeat them', async () => {
    const ctx = await testContext();
    await ctx.store.remove('showings', { organization_id: DEMO_ORG_ID });
    const lead = await ctx.store.insert('leads', {
      organization_id: DEMO_ORG_ID,
      name: 'Jo Lee',
      phone: '+13125550666',
      stage: 'showing_booked',
    });
    const listing = (
      await ctx.store.select('listings', {
        where: { organization_id: DEMO_ORG_ID, status: 'active' },
        limit: 1,
      })
    )[0]!;
    const s = new Date(Date.now() + 6 * 3_600_000);
    await ctx.store.insert('showings', {
      organization_id: DEMO_ORG_ID,
      lead_id: lead.id,
      listing_id: listing.id,
      call_id: null,
      starts_at: s.toISOString(),
      ends_at: new Date(s.getTime() + 1_800_000).toISOString(),
      status: 'scheduled',
      google_event_id: null,
      idempotency_key: 'sw1',
      reminder_sent_at: null,
    });
    expect((await sweepOnce(ctx)).reminded).toBe(1);
    expect((await sweepOnce(ctx)).reminded).toBe(0);
  });
});

describe('retention', () => {
  it('purges calls older than the retention window with their audio, keeps leads and recent calls', async () => {
    const { purgeExpiredData } = await import('@estate/shared');
    const ctx = await testContext();
    await ctx.store.update('organizations', { id: DEMO_ORG_ID }, { data_retention_days: 30 });
    const mk = (days: number, extra = {}) =>
      ctx.store.insert('calls', {
        organization_id: DEMO_ORG_ID,
        started_at: new Date(Date.now() - days * 86_400_000).toISOString(),
        status: 'completed',
        transcript: [],
        extracted_data: {},
        ...extra,
      });
    const oldCall = await mk(45, {
      recording_url: `storage://recordings/${DEMO_ORG_ID}/old.mp3`,
      voicemail_url: `storage://recordings/${DEMO_ORG_ID}/old-voicemail.mp3`,
    });
    const failing = await mk(50, { recording_url: 'storage://recordings/x/fail.mp3' });
    const fresh = await mk(5);
    await ctx.store.insert('call_events', {
      organization_id: DEMO_ORG_ID,
      call_id: oldCall.id,
      type: 'transcript',
      payload: {},
      ts: new Date().toISOString(),
    });
    const leadsBefore = (
      await ctx.store.select('leads', { where: { organization_id: DEMO_ORG_ID } })
    ).length;
    const removed: string[] = [];
    const r = await purgeExpiredData(ctx.store, {
      removeRecording: async (ref) => {
        if (ref.includes('fail')) throw new Error('storage down');
        removed.push(ref);
      },
    });
    expect(removed).toHaveLength(2);
    expect(await repo.call(ctx.store, oldCall.id)).toBeNull();
    expect(await repo.call(ctx.store, fresh.id)).not.toBeNull();
    expect(await repo.call(ctx.store, failing.id)).not.toBeNull(); // audio delete failed: keep the row, retry next run
    expect(r.calls).toBeGreaterThanOrEqual(1);
    expect(
      (await ctx.store.select('leads', { where: { organization_id: DEMO_ORG_ID } })).length,
    ).toBe(leadsBefore);
  });
});
