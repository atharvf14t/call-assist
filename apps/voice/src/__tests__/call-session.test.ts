import { repo, type Lead } from '@estate/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { activeCalls, CallRuntime } from '../call-session';
import type { AppContext } from '../app-context';
import { DEMO_ORG_ID, DEMO_PHONE, FakeProvider, testContext, waitFor } from './helpers';

const fast = {
  turnIdleMs: 40,
  silenceNudgeMs: 120,
  recordingWaitMs: 60,
  emitThrottleMs: 0,
  endCallGraceMs: 30,
};

async function setup(over: { from?: string; ctx?: AppContext } = {}) {
  const ctx = over.ctx ?? (await testContext());
  const provider = new FakeProvider();
  const org = (await repo.org(ctx.store, DEMO_ORG_ID))!;
  const cfg = (await repo.config(ctx.store, DEMO_ORG_ID))!;
  const from = over.from ?? '+13125550123';
  const call = await ctx.store.insert('calls', {
    organization_id: org.id,
    twilio_call_sid: 'CAr1',
    from_number: from,
    to_number: DEMO_PHONE,
    started_at: new Date().toISOString(),
    status: 'ringing',
    transcript: [],
    extracted_data: {},
  });
  const lead = (await repo.leadByPhone(ctx.store, org.id, from)) as Lead | null;
  const incoming = { sessionId: 'sess_r1', headers: {}, from, to: DEMO_PHONE };
  const rt = new CallRuntime({ ctx, provider, call, incoming, org, cfg, lead, timing: fast });
  await rt.start();
  const events = async () =>
    (await ctx.store.select('call_events', { where: { call_id: call.id } })).map((e) => ({
      type: e.type,
      p: e.payload,
    }));
  return { ctx, provider, rt, call, events };
}

afterEach(() => activeCalls.clear());

describe('CallRuntime', () => {
  it('coalesces deltas into live transcript events, runs a tool, and finalises with post-call', async () => {
    const { ctx, provider, rt, call, events } = await setup();
    provider.emit({ type: 'ready' });
    provider.emit({
      type: 'transcript',
      role: 'assistant',
      text: 'Hi, this is the AI ',
      startMs: 0,
    });
    provider.emit({
      type: 'transcript',
      role: 'assistant',
      text: 'assistant. How can I help?',
      startMs: 400,
    });
    provider.emit({
      type: 'transcript',
      role: 'caller',
      text: 'Do you have a condo under ',
      startMs: 2000,
    });
    provider.emit({ type: 'transcript', role: 'caller', text: 'a million?', startMs: 2300 });
    provider.emit({
      type: 'tool_call',
      callId: 'c1',
      name: 'search_listings',
      args: JSON.stringify({ query: 'condo', max_price: 1000000 }),
    });
    await waitFor(() => provider.toolResults.length === 1);
    expect(JSON.parse(provider.toolResults[0]!.output)).toHaveProperty('results');

    provider.emit({
      type: 'transcript',
      role: 'assistant',
      text: 'I found a couple of options.',
      startMs: 5000,
    });
    provider.emit({ type: 'closed', reason: 'hangup', seconds: 75 });
    await rt.done;

    const ev = await events();
    const t = ev.filter((e) => e.type === 'transcript').map((e) => e.p as any);
    const first = t.filter((x) => x.role === 'assistant')[0];
    // growing text under one turn id, ending final with the full text
    const sameTurn = t.filter((x) => x.turn_id === first.turn_id);
    expect(sameTurn.at(-1)).toMatchObject({
      final: true,
      text: 'Hi, this is the AI assistant. How can I help?',
    });
    expect(ev.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'call_started',
        'call_context',
        'tool',
        'call_ended',
        'postcall_done',
      ]),
    );
    expect(ev.find((e) => e.type === 'tool')!.p).toMatchObject({ name: 'search_listings' });

    const row = (await repo.call(ctx.store, call.id))!;
    expect(row.status).toBe('completed');
    expect(row.duration_seconds).toBe(75);
    expect(row.transcript.map((x) => x.role)).toEqual(['assistant', 'caller', 'assistant']);
    expect(row.transcript[1]!.text).toBe('Do you have a condo under a million?');
    expect(row.openai_session_id).toBe('sess_r1');
    expect(row.postcall_status).toBe('done');
    expect(row.summary).toBeTruthy();
    expect(activeCalls.has(call.id)).toBe(false);
  });

  it('marks an assistant turn as interrupted when the caller barges in', async () => {
    const { provider, rt, events } = await setup();
    provider.emit({
      type: 'transcript',
      role: 'assistant',
      text: 'Let me tell you about the',
      startMs: 0,
    });
    provider.emit({
      type: 'transcript',
      role: 'caller',
      text: 'Sorry, one question',
      startMs: 100,
    });
    provider.emit({ type: 'closed', reason: 'x', seconds: 5 });
    await rt.done;
    const t = (await events()).filter((e) => e.type === 'transcript').map((e) => e.p as any);
    expect(t.find((x) => x.role === 'assistant' && x.final)).toMatchObject({ interrupted: true });
  });

  it('returns a graceful error to the model when a tool throws and keeps the call alive', async () => {
    const { provider, rt } = await setup();
    provider.emit({ type: 'tool_call', callId: 'bad', name: 'book_showing', args: '{not json' });
    await waitFor(() => provider.toolResults.length === 1);
    expect(JSON.parse(provider.toolResults[0]!.output).error).toMatch(/failed/i);
    provider.emit({ type: 'closed', reason: 'x', seconds: 3 });
    await rt.done;
  });

  it('books a real showing through tool calls and records it on the call', async () => {
    const { ctx, provider, rt, call } = await setup();
    provider.emit({
      type: 'tool_call',
      callId: 's1',
      name: 'search_listings',
      args: JSON.stringify({ listing_type: 'sale' }),
    });
    await waitFor(() => provider.toolResults.length === 1);
    const listing = JSON.parse(provider.toolResults[0]!.output).results[0];
    provider.emit({
      type: 'tool_call',
      callId: 's2',
      name: 'save_lead_info',
      args: JSON.stringify({ name: 'Sam Rivera', phone: '+13125550123' }),
    });
    await waitFor(() => provider.toolResults.length === 2);
    provider.emit({
      type: 'tool_call',
      callId: 's3',
      name: 'get_available_slots',
      args: JSON.stringify({ listing_id: listing.listing_id }),
    });
    await waitFor(() => provider.toolResults.length === 3);
    const slots = JSON.parse(provider.toolResults[2]!.output).slots;
    expect(slots.length).toBeGreaterThan(0);
    provider.emit({
      type: 'tool_call',
      callId: 's4',
      name: 'book_showing',
      args: JSON.stringify({
        listing_id: listing.listing_id,
        starts_at: slots[0].starts_at,
        name: 'Sam Rivera',
        phone: '+13125550123',
      }),
    });
    await waitFor(() => provider.toolResults.length === 4);
    expect(JSON.parse(provider.toolResults[3]!.output)).toMatchObject({ booked: true });
    provider.emit({ type: 'closed', reason: 'x', seconds: 90 });
    await rt.done;
    const row = (await repo.call(ctx.store, call.id))!;
    expect(row.outcome).toBe('showing_booked');
    expect(row.lead_id).toBeTruthy();
    expect(
      await ctx.store.select('showings', {
        where: { organization_id: DEMO_ORG_ID, lead_id: row.lead_id },
      }),
    ).toHaveLength(1);
  });

  it('nudges a silent caller twice, then ends the call as abandoned', async () => {
    const { ctx, provider, rt, call } = await setup();
    await waitFor(() => provider.hungUp.length === 1, 4000);
    expect(provider.instructions).toHaveLength(2);
    await rt.done;
    expect((await repo.call(ctx.store, call.id))!.outcome).toBe('abandoned');
  });

  it('hangs up after the goodbye when the model ends the call', async () => {
    const { ctx, provider, rt, call } = await setup();
    provider.emit({ type: 'transcript', role: 'caller', text: 'Thanks, bye', startMs: 100 });
    provider.emit({
      type: 'tool_call',
      callId: 'e1',
      name: 'end_call',
      args: JSON.stringify({ outcome: 'info_provided' }),
    });
    await waitFor(() => provider.hungUp.length === 1, 3000);
    await rt.done;
    expect((await repo.call(ctx.store, call.id))!.outcome).toBe('info_provided');
  });

  it('on a fatal provider error flags ai_failed and hangs up so Twilio can forward', async () => {
    const { ctx, provider, rt, call } = await setup();
    provider.emit({ type: 'error', message: 'sideband lost', fatal: true });
    await waitFor(() => provider.hungUp.length === 1);
    await rt.done;
    const row = (await repo.call(ctx.store, call.id))!;
    expect(row.extracted_data.ai_failed).toBe(true);
    expect(row.status).toBe('failed'); // no caller speech: nothing to analyse
  });

  it('keeps status forwarded if the dial-action handler already forwarded the call', async () => {
    const { ctx, provider, rt, call } = await setup();
    provider.emit({ type: 'transcript', role: 'caller', text: 'hello', startMs: 10 });
    await ctx.store.update('calls', { id: call.id }, { status: 'forwarded' });
    provider.emit({ type: 'closed', reason: 'x', seconds: 10 });
    await rt.done;
    expect((await repo.call(ctx.store, call.id))!.status).toBe('forwarded');
  });

  it('waits for the recording gate before post-call analysis', async () => {
    const ctx = await testContext();
    const provider = new FakeProvider();
    const org = (await repo.org(ctx.store, DEMO_ORG_ID))!;
    const cfg = (await repo.config(ctx.store, DEMO_ORG_ID))!;
    const call = await ctx.store.insert('calls', {
      organization_id: org.id,
      from_number: '+13125550999',
      to_number: DEMO_PHONE,
      started_at: new Date().toISOString(),
      status: 'ringing',
      transcript: [],
      extracted_data: {},
    });
    const rt = new CallRuntime({
      ctx,
      provider,
      call,
      incoming: { sessionId: 's', headers: {}, from: null, to: null },
      org,
      cfg,
      lead: null,
      timing: { ...fast, recordingWaitMs: 5000 },
    });
    await rt.start();
    provider.emit({ type: 'transcript', role: 'caller', text: 'hi', startMs: 1 });
    provider.emit({ type: 'closed', reason: 'x', seconds: 10 });
    await waitFor(async () => (await repo.call(ctx.store, call.id))!.status === 'completed');
    await new Promise((r) => setTimeout(r, 150));
    expect((await repo.call(ctx.store, call.id))!.postcall_status).toBe('pending');
    rt.recordingStored();
    await rt.done;
    expect((await repo.call(ctx.store, call.id))!.postcall_status).toBe('done');
  });
});

describe('transfer', () => {
  const anyHours = async (ctx: AppContext) => {
    const cfg = (await repo.config(ctx.store, DEMO_ORG_ID))!;
    await ctx.store.update(
      'assistant_configs',
      { organization_id: DEMO_ORG_ID },
      { transfer_rules: { ...cfg.transfer_rules, transfer_during_hours_only: false } },
    );
  };

  it('transfers through Twilio by replacing the call TwiML', async () => {
    const updates: { sid: string; patch: any }[] = [];
    const ctx = await testContext({
      twilio: {
        updateCall: async (sid: string, patch: any) => void updates.push({ sid, patch }),
      } as any,
    });
    await anyHours(ctx);
    const { provider, rt, call } = await setup({ ctx });
    provider.emit({
      type: 'tool_call',
      callId: 't1',
      name: 'transfer_to_agent',
      args: JSON.stringify({ reason: 'wants to make an offer' }),
    });
    await waitFor(() => provider.toolResults.length === 1);
    expect(JSON.parse(provider.toolResults[0]!.output)).toMatchObject({ transferred: true });
    expect(updates[0]!.sid).toBe('CAr1');
    expect(updates[0]!.patch.twiml).toContain('<Number>+15125550142</Number>');
    provider.emit({ type: 'closed', reason: 'dial replaced', seconds: 30 });
    await rt.done;
    expect((await repo.call(ctx.store, call.id))!.outcome).toBe('transferred');
  });

  it('falls back to taking a message if the Twilio update fails', async () => {
    const ctx = await testContext({
      twilio: { updateCall: async () => Promise.reject(new Error('twilio down')) } as any,
    });
    await anyHours(ctx);
    const { provider, rt } = await setup({ ctx });
    provider.emit({
      type: 'tool_call',
      callId: 't1',
      name: 'transfer_to_agent',
      args: JSON.stringify({ reason: 'x' }),
    });
    await waitFor(() => provider.toolResults.length === 1);
    expect(JSON.parse(provider.toolResults[0]!.output).transferred).toBe(false);
    provider.emit({ type: 'closed', reason: 'x', seconds: 5 });
    await rt.done;
  });

  it('supports the dashboard transfer button', async () => {
    const updates: any[] = [];
    const ctx = await testContext({
      twilio: { updateCall: async (_s: string, p: any) => void updates.push(p) } as any,
    });
    const { provider, rt } = await setup({ ctx });
    expect(await rt.manualTransfer('owner@x.com')).toMatchObject({ ok: true });
    expect(updates[0].twiml).toContain('<Dial');
    provider.emit({ type: 'closed', reason: 'x', seconds: 5 });
    await rt.done;
  });
});
