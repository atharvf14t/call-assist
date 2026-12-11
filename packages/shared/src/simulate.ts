import { startAssistantSession } from './assistant';
import { processCompletedCall } from './postcall';
import type { AppServices } from './services';
import { repo } from './store';
import type { Call, CallEvent, Listing, TranscriptTurn } from './types';
import { sleep, uuid } from './util';

/** Persist a call event (Supabase Realtime streams these rows to the Live Calls page). */
export async function recordCallEvent(
  app: Pick<AppServices, 'svc'>,
  orgId: string,
  callId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<CallEvent> {
  return app.svc.store.insert('call_events', {
    organization_id: orgId,
    call_id: callId,
    type,
    payload,
    ts: new Date().toISOString(),
  });
}

export type Scenario = 'buyer_showing' | 'renter' | 'info_question' | 'transfer' | 'returning';
export const SCENARIOS: Scenario[] = [
  'buyer_showing',
  'renter',
  'info_question',
  'transfer',
  'returning',
];

const NAMES = [
  'Priya Shah',
  'Marcus Webb',
  'Lena Ortiz',
  'Daniel Park',
  'Tamara Nolan',
  'Victor Hale',
];

function k(n: number) {
  return n >= 1_000_000
    ? `${Math.round((n / 1_000_000) * 100) / 100} million`
    : `${Math.round(n / 1000)} thousand`;
}

export function buildCallerScript(scenario: Scenario, name: string, l: Listing): string[] {
  const budget = Math.ceil((l.price * 1.05) / 10000) * 10000;
  switch (scenario) {
    case 'buyer_showing':
      return [
        `Hi, my name is ${name}. I'm looking to buy a ${l.beds}-bedroom in ${l.neighborhood}, up to ${k(budget)}.`,
        `What's the HOA situation there?`,
        `Do you know what the property taxes are?`,
        `I'd love to see it. We're pre-approved and want to move within two months.`,
        `The first one works.`,
        `No, that's all. Thanks, bye!`,
      ];
    case 'renter':
      return [
        `Hi, my name is ${name}. I'm looking to rent a one bedroom around Bouldin Creek, and I have a small dog.`,
        `What's the pet policy?`,
        `That sounds good. I'm hoping to move within a month. Can I see it?`,
        `The first one is great.`,
        `That's all, thanks, bye!`,
      ];
    case 'info_question':
      return [
        `Hi, I'm just calling about ${l.address}. Is it still available?`,
        `How many parking spots does it have?`,
        `And what year was it built?`,
        `Great, thanks. That's all, bye!`,
      ];
    case 'transfer':
      return [
        `Hi, my name is ${name}. Can I speak to a real person please? I want to make an offer.`,
      ];
    case 'returning':
      return [
        `Hi, it's ${name} again. I wanted to ask about the price of ${l.address}.`,
        `Could I see it sometime this week?`,
        `The first one works.`,
        `That's all, bye!`,
      ];
  }
}

export interface SimulateOptions {
  orgId: string;
  scenario?: Scenario;
  /** milliseconds multiplier for pacing. 0 = instant (tests). 1 = demo pace. */
  pace?: number;
  /** Called as soon as the call row exists so the HTTP handler can return the id. */
  onCreated?: (callId: string) => void;
}

/**
 * Drives a fake inbound call through the real pipeline: call row → live events → assistant + tool handlers
 * (real calendar/booking logic) → finalisation → post-call analysis → notifications → usage.
 */
export async function simulateCall(
  app: AppServices,
  opts: SimulateOptions,
): Promise<{ callId: string }> {
  const { svc } = app;
  const pace = opts.pace ?? 1;
  const org = await repo.org(svc.store, opts.orgId);
  if (!org) throw new Error('organization not found');
  const phoneRow = await repo.phone(svc.store, opts.orgId);
  const listings = (await svc.store.select('listings', {
    where: { organization_id: opts.orgId, status: 'active' },
  })) as Listing[];
  const sale = listings.filter((l) => l.listing_type === 'sale');
  if (!sale.length) throw new Error('Add at least one active listing before simulating a call');
  const scenario =
    opts.scenario ??
    (['buyer_showing', 'buyer_showing', 'renter', 'info_question', 'returning'] as Scenario[])[
      Math.floor(Math.random() * 5)
    ]!;
  const listing = sale[Math.floor(Math.random() * sale.length)]!;

  let name = NAMES[Math.floor(Math.random() * NAMES.length)]!;
  let from = `+1737555${String(Math.floor(1000 + Math.random() * 8999))}`;
  if (scenario === 'returning') {
    const existing = (
      await svc.store.select('leads', { where: { organization_id: opts.orgId }, limit: 20 })
    ).filter((l) => l.phone && l.name);
    const lead = existing[Math.floor(Math.random() * existing.length)];
    if (lead) {
      name = lead.name!;
      from = lead.phone!;
    }
  }

  const callRow: Call = await svc.store.insert('calls', {
    organization_id: opts.orgId,
    lead_id: null,
    twilio_call_sid: `CAsim${uuid().replace(/-/g, '').slice(0, 26)}`,
    from_number: from,
    to_number: phoneRow?.e164 ?? null,
    started_at: new Date().toISOString(),
    status: 'in_progress',
    transcript: [],
    extracted_data: { simulated: true },
    after_hours: false,
    agent_unavailable: true,
  });
  opts.onCreated?.(callRow.id);
  const t0 = Date.now();
  const transcript: TranscriptTurn[] = [];
  const ev = (type: string, payload: Record<string, unknown>) =>
    recordCallEvent(app, opts.orgId, callRow.id, type, payload);

  await ev('call_started', { from, to: phoneRow?.e164 ?? null, simulated: true });

  const session = await startAssistantSession({
    svc,
    llm: app.llm,
    embedder: app.embedder,
    orgId: opts.orgId,
    callId: callRow.id,
    callerPhone: from,
    textModel: app.env.ASSISTANT_TEXT_MODEL,
    hooks: { event: (type, payload) => void ev(type, payload), transfer: async () => undefined },
  });
  const known = session.state.leadId
    ? await repo.lead(svc.store, opts.orgId, session.state.leadId)
    : null;
  await ev('call_context', {
    returning_caller: Boolean(known),
    lead_name: known?.name ?? null,
    lead_id: known?.id ?? null,
    prompt_version: session.prompt.version,
  });

  // Streams a turn word-by-word so the live transcript animates.
  const speak = async (role: 'assistant' | 'caller', text: string) => {
    const turnId = uuid();
    const words = text.split(' ');
    const step = Math.max(2, Math.ceil(words.length / 6));
    for (let i = step; i < words.length; i += step) {
      await ev('transcript', {
        turn_id: turnId,
        role,
        text: words.slice(0, i).join(' '),
        final: false,
        t: Date.now() - t0,
      });
      if (pace) await sleep(220 * pace);
    }
    const turn = { role, text, t: Date.now() - t0 } as TranscriptTurn;
    transcript.push(turn);
    await ev('transcript', { turn_id: turnId, role, text, final: true, t: turn.t });
  };

  const script = buildCallerScript(scenario, name, listing);
  try {
    await speak('assistant', session.prompt.openingLine);
    for (const line of script) {
      if (pace) await sleep(Math.min(2200, 500 + line.length * 18) * pace);
      await speak('caller', line);
      if (pace) await sleep(450 * pace);
      const reply = await session.reply(line);
      await speak('assistant', reply.text);
      await svc.store.update('calls', { id: callRow.id }, { transcript });
      if (reply.ended || session.state.transferred) break;
    }
  } catch (err) {
    svc.log.error({ err: String(err), callId: callRow.id }, 'simulated call errored');
    await ev('error', { message: String(err) });
  }

  const durationSeconds = Math.max(
    20,
    Math.round((Date.now() - t0) / 1000) + (pace === 0 ? 45 : 0),
  );
  await svc.store.update(
    'calls',
    { id: callRow.id },
    {
      transcript,
      ended_at: new Date().toISOString(),
      duration_seconds: durationSeconds,
      status: 'completed',
      recording_url: `mock://recording/${callRow.id}`,
      outcome: session.state.outcome,
      lead_id: session.state.leadId,
    },
  );
  await ev('call_ended', { duration_seconds: durationSeconds, outcome: session.state.outcome });
  await processCompletedCall(app.postCallDeps, callRow.id);
  await ev('postcall_done', {});
  return { callId: callRow.id };
}
