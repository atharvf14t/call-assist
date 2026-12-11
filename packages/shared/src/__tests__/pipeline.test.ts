import { describe, expect, it } from 'vitest';
import { simulateCall } from '../simulate';
import { processCompletedCall } from '../postcall';
import { makeApp } from './helpers';

describe('simulated call through the full pipeline', () => {
  it('buyer scenario: transcript, lead capture, showing, summary, score, alerts', async () => {
    const { app, store, orgId } = await makeApp();
    const before = (await store.select('calls', { where: { organization_id: orgId } })).length;
    const { callId } = await simulateCall(app, { orgId, scenario: 'buyer_showing', pace: 0 });
    const call = (await store.select('calls', { where: { id: callId } }))[0]!;
    expect(before + 1).toBe(
      (await store.select('calls', { where: { organization_id: orgId } })).length,
    );
    expect(call.status).toBe('completed');
    expect(call.postcall_status).toBe('done');
    expect(call.transcript.length).toBeGreaterThan(6);
    expect(call.transcript[0]!.text).toMatch(/AI assistant/);
    expect(call.summary).toBeTruthy();
    expect(call.estimated_cost).toBeGreaterThan(0);
    expect(call.outcome).toBe('showing_booked');
    const showings = await store.select('showings', { where: { call_id: callId } });
    expect(showings).toHaveLength(1);
    const lead = (await store.select('leads', { where: { id: call.lead_id! } }))[0]!;
    expect(lead.score).toBe('hot');
    expect(lead.stage).toBe('showing_booked');
    const oq = await store.select('open_questions', { where: { call_id: callId } });
    expect(oq.length).toBeGreaterThan(0); // property taxes are not in listing data
    const events = await store.select('call_events', { where: { call_id: callId } });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'call_started',
        'transcript',
        'lead_update',
        'showing_booked',
        'call_ended',
      ]),
    );
    const sms = (app.svc.sms as unknown as { sent: { to: string; body: string }[] }).sent;
    expect(sms.some((m) => m.to === call.from_number)).toBe(true); // lead confirmation
    expect(sms.some((m) => m.to === '+15125550142' && /New call/.test(m.body))).toBe(true); // agent summary
  });

  it('post-call processing is idempotent', async () => {
    const { app, store, orgId } = await makeApp();
    const { callId } = await simulateCall(app, { orgId, scenario: 'info_question', pace: 0 });
    const usage1 = (await store.select('usage_monthly', { where: { organization_id: orgId } }))[0]!
      .seconds_used;
    const again = await processCompletedCall(app.postCallDeps, callId);
    expect(again.status).toBe('skipped');
    expect(
      (await store.select('usage_monthly', { where: { organization_id: orgId } }))[0]!.seconds_used,
    ).toBe(usage1);
  });

  it('keeps the raw transcript even when AI analysis fails', async () => {
    const { app, store, orgId } = await makeApp();
    const failing = {
      ...app.postCallDeps,
      llm: {
        mock: false,
        respond: async () => {
          throw new Error('x');
        },
        json: async () => {
          throw new Error('model down');
        },
      },
    };
    const call = await store.insert('calls', {
      organization_id: orgId,
      from_number: '+15125550111',
      status: 'completed',
      duration_seconds: 80,
      transcript: [
        { role: 'caller', text: 'Hi I want to buy', t: 0 },
        { role: 'assistant', text: 'Sure!', t: 900 },
      ],
    });
    const res = await processCompletedCall(failing, call.id);
    expect(res.status).toBe('done'); // heuristic fallback
    const after = (await store.select('calls', { where: { id: call.id } }))[0]!;
    expect(after.transcript).toHaveLength(2);
    expect(after.summary).toBeTruthy();
  });

  it('returning caller is recognised by phone number', async () => {
    const { app, store, orgId } = await makeApp();
    const lead = (await store.select('leads', { where: { organization_id: orgId }, limit: 1 }))[0]!;
    const { startAssistantSession } = await import('../assistant');
    const s = await startAssistantSession({
      svc: app.svc,
      llm: app.llm,
      embedder: app.embedder,
      orgId,
      callId: null,
      callerPhone: lead.phone,
      textModel: 'x',
    });
    expect(s.prompt.openingLine).toContain(lead.name!.split(' ')[0]);
    expect(s.prompt.openingLine).toMatch(/AI assistant/);
    expect(s.prompt.backend).toContain('Returning caller');
  });
});
