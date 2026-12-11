import { DateTime } from 'luxon';
import { notifyAgent, type Services } from './integrations';
import type { LlmClient } from './llm';
import { estimateCost, recordCallUsage, type Rates } from './usage';
import { repo } from './store';
import type { Call, CallOutcome, Lead, Organization, Score, Sentiment, Showing } from './types';
import { formatMoney } from './util';

export interface PostCallAnalysis {
  summary: string;
  lead: {
    name: string | null;
    email: string | null;
    intent: Lead['intent'];
    budget_min: number | null;
    budget_max: number | null;
    timeline: string | null;
    preferred_areas: string[];
    beds_needed: number | null;
    financing_status: string | null;
    has_agent: boolean | null;
  };
  score: Score;
  score_reason: string;
  sentiment: Sentiment;
  open_questions: string[];
  recommended_next_action: string;
  outcome: CallOutcome;
  is_spam: boolean;
}

const nullable = (type: string) => ({ type: [type, 'null'] });

/** JSON schema (strict structured output) for SUMMARY_MODEL. */
export const ANALYSIS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'summary',
    'lead',
    'score',
    'score_reason',
    'sentiment',
    'open_questions',
    'recommended_next_action',
    'outcome',
    'is_spam',
  ],
  properties: {
    summary: { type: 'string', description: 'Exactly three sentences.' },
    lead: {
      type: 'object',
      additionalProperties: false,
      required: [
        'name',
        'email',
        'intent',
        'budget_min',
        'budget_max',
        'timeline',
        'preferred_areas',
        'beds_needed',
        'financing_status',
        'has_agent',
      ],
      properties: {
        name: nullable('string'),
        email: nullable('string'),
        intent: { type: ['string', 'null'], enum: ['buy', 'rent', 'sell', 'browsing', null] },
        budget_min: nullable('number'),
        budget_max: nullable('number'),
        timeline: nullable('string'),
        preferred_areas: { type: 'array', items: { type: 'string' } },
        beds_needed: nullable('number'),
        financing_status: nullable('string'),
        has_agent: nullable('boolean'),
      },
    },
    score: { type: 'string', enum: ['hot', 'warm', 'cold'] },
    score_reason: { type: 'string', description: 'One line.' },
    sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
    open_questions: { type: 'array', items: { type: 'string' } },
    recommended_next_action: { type: 'string' },
    outcome: {
      type: 'string',
      enum: [
        'showing_booked',
        'info_provided',
        'callback_needed',
        'transferred',
        'voicemail',
        'abandoned',
      ],
    },
    is_spam: { type: 'boolean' },
  },
} as const;

const ANALYSIS_SYSTEM = `You analyse a phone call between an AI receptionist and a real-estate lead, for the agent who owns the business.
Return JSON only. Rules:
- summary: exactly 3 sentences: who called and why, what was discussed/decided, and what happens next.
- lead: only facts the caller actually stated. Use null / [] when unknown. Never invent.
- score: hot = ready to act soon (booked a showing, pre-approved, short timeline, specific listing); warm = real interest but vague timing/budget; cold = browsing, no timeline, spam, wrong number.
- score_reason: one line.
- open_questions: questions the assistant could not answer.
- recommended_next_action: one concrete next step for the agent.
- outcome: the best fit. is_spam: true for robocalls/solicitation.`;

export function transcriptToText(call: Pick<Call, 'transcript'>): string {
  return call.transcript
    .map(
      (t) =>
        `${t.role === 'caller' ? 'Caller' : t.role === 'assistant' ? 'Assistant' : 'System'}: ${t.text}`,
    )
    .join('\n');
}

/** Deterministic fallback used in mock mode or when the model call fails. */
export function heuristicAnalysis(
  call: Call,
  lead: Lead | null,
  showings: Showing[],
  openQuestions: string[],
): PostCallAnalysis {
  const booked = showings.length > 0;
  const who = lead?.name ?? 'The caller';
  const want =
    lead?.intent === 'rent'
      ? 'renting a home'
      : lead?.intent === 'sell'
        ? 'selling a property'
        : lead?.intent === 'buy'
          ? 'buying a home'
          : 'property information';
  const budget = lead?.budget_max ? ` with a budget up to ${formatMoney(lead.budget_max)}` : '';
  const hasData = Boolean(lead?.intent && (lead.budget_max || lead.timeline));
  const score: Score =
    booked || (hasData && lead?.timeline && /week|month|asap|soon|immediately/i.test(lead.timeline))
      ? 'hot'
      : hasData
        ? 'warm'
        : 'cold';
  const outcome: CallOutcome =
    call.outcome ??
    (booked
      ? 'showing_booked'
      : openQuestions.length
        ? 'callback_needed'
        : call.transcript.length > 2
          ? 'info_provided'
          : 'abandoned');
  return {
    summary: `${who} called about ${want}${budget}. ${booked ? 'A showing was booked during the call.' : "The assistant shared listing information from the agent's inventory."} ${openQuestions.length ? 'The agent should follow up on the open questions.' : 'No further action was requested.'}`,
    lead: {
      name: lead?.name ?? null,
      email: lead?.email ?? null,
      intent: lead?.intent ?? null,
      budget_min: lead?.budget_min ?? null,
      budget_max: lead?.budget_max ?? null,
      timeline: lead?.timeline ?? null,
      preferred_areas: lead?.preferred_areas ?? [],
      beds_needed: lead?.beds_needed ?? null,
      financing_status: lead?.financing_status ?? null,
      has_agent: lead?.has_agent ?? null,
    },
    score,
    score_reason: booked
      ? 'Booked a showing'
      : hasData
        ? 'Shared budget and timeline'
        : 'Little qualifying information shared',
    sentiment: 'positive',
    open_questions: openQuestions,
    recommended_next_action: booked
      ? 'Confirm the showing the day before.'
      : openQuestions.length
        ? 'Call back with answers to the open questions.'
        : 'Send a follow-up text with matching listings.',
    outcome,
    is_spam: false,
  };
}

export interface PostCallDeps {
  svc: Services;
  llm: LlmClient;
  summaryModel: string;
  rates: Rates;
  maxDailySpendUsd: number;
  agencyAdmin?: { email?: string; phone?: string };
}

function mergeLead(lead: Lead, a: PostCallAnalysis): Partial<Lead> {
  const patch: Partial<Lead> = { score: a.score, score_reason: a.score_reason };
  const L = a.lead;
  // Never overwrite something the live call already captured with a null.
  if (L.name && !lead.name) patch.name = L.name;
  if (L.email && !lead.email) patch.email = L.email;
  if (L.intent && !lead.intent) patch.intent = L.intent;
  if (L.budget_min != null && lead.budget_min == null) patch.budget_min = L.budget_min;
  if (L.budget_max != null && lead.budget_max == null) patch.budget_max = L.budget_max;
  if (L.timeline && !lead.timeline) patch.timeline = L.timeline;
  if (L.preferred_areas.length)
    patch.preferred_areas = [...new Set([...lead.preferred_areas, ...L.preferred_areas])];
  if (L.beds_needed != null && lead.beds_needed == null) patch.beds_needed = L.beds_needed;
  if (L.financing_status && !lead.financing_status) patch.financing_status = L.financing_status;
  if (L.has_agent != null && lead.has_agent == null) patch.has_agent = L.has_agent;
  if (a.is_spam) patch.is_spam = true;
  return patch;
}

/**
 * Runs after the call completed. The raw transcript + recording are already persisted by the voice server,
 * so any failure here cannot lose the call. Idempotent: only the first invocation does work.
 */
export async function processCompletedCall(
  deps: PostCallDeps,
  callId: string,
): Promise<{ status: 'done' | 'failed' | 'skipped' }> {
  const { svc } = deps;
  const log = svc.log.child({ callId, stage: 'postcall' });
  // Claim: pending → processing. If nothing updates, someone else owns it.
  const claimed = await svc.store.update(
    'calls',
    { id: callId, postcall_status: 'pending' },
    { postcall_status: 'processing' },
  );
  const call = claimed[0];
  if (!call) {
    log.info('post-call already claimed or finished');
    return { status: 'skipped' };
  }
  const org = await repo.org(svc.store, call.organization_id);
  if (!org) {
    await svc.store.update('calls', { id: callId }, { postcall_status: 'failed' });
    return { status: 'failed' };
  }

  const duration =
    call.duration_seconds ||
    Math.max(
      0,
      Math.round(
        (new Date(call.ended_at ?? Date.now()).getTime() - new Date(call.started_at).getTime()) /
          1000,
      ),
    );
  const aiHandled = !['forwarded', 'voicemail'].includes(call.status);
  // Cost + usage are recorded first so they survive an AI failure.
  const cost = estimateCost(duration, deps.rates, { aiHandled, analysed: aiHandled });
  try {
    if (aiHandled && duration > 0) {
      await recordCallUsage({
        svc,
        org,
        durationSeconds: duration,
        cost,
        maxDailySpendUsd: deps.maxDailySpendUsd,
        agencyAdmin: deps.agencyAdmin,
        callId,
      });
    }
  } catch (err) {
    log.error({ err: String(err) }, 'usage recording failed');
  }
  await svc.store.update(
    'calls',
    { id: callId },
    { duration_seconds: duration, estimated_cost: cost.total },
  );

  const lead = call.lead_id ? await repo.lead(svc.store, org.id, call.lead_id) : null;
  const showings = await svc.store.select('showings', {
    where: { organization_id: org.id, call_id: callId },
  });
  const openQs = (await svc.store.select('open_questions', { where: { call_id: callId } })).map(
    (q) => q.question,
  );

  let analysis: PostCallAnalysis;
  let usedModel = false;
  try {
    if (call.transcript.length === 0) throw new Error('empty transcript');
    if (deps.llm.mock) throw new Error('mock llm');
    const context = [
      `Business: ${org.name}`,
      `Caller number: ${call.from_number ?? 'unknown'}`,
      `Showings booked during call: ${showings.length ? showings.map((s) => s.starts_at).join(', ') : 'none'}`,
      `Open questions logged: ${openQs.join(' | ') || 'none'}`,
      `Tool-captured lead record: ${JSON.stringify(lead ? { name: lead.name, intent: lead.intent, budget_max: lead.budget_max, timeline: lead.timeline } : null)}`,
      '--- TRANSCRIPT ---',
      transcriptToText(call),
    ].join('\n');
    analysis = await deps.llm.json<PostCallAnalysis>({
      model: deps.summaryModel,
      system: ANALYSIS_SYSTEM,
      user: context,
      name: 'call_analysis',
      schema: ANALYSIS_SCHEMA as unknown as Record<string, unknown>,
    });
    usedModel = true;
  } catch (err) {
    if (!deps.llm.mock && call.transcript.length > 0)
      log.error({ err: String(err) }, 'AI analysis failed; using heuristic fallback');
    analysis = heuristicAnalysis(call, lead, showings, openQs);
  }
  if (showings.length) analysis.outcome = 'showing_booked';
  if (call.outcome && call.outcome !== 'abandoned' && !showings.length)
    analysis.outcome = call.outcome;

  try {
    let leadAfter = lead;
    if (lead) {
      const patch = mergeLead(lead, analysis);
      leadAfter = (await svc.store.update('leads', { id: lead.id }, patch))[0] ?? lead;
    }
    await svc.store.update(
      'calls',
      { id: callId },
      {
        summary: analysis.summary,
        sentiment: analysis.sentiment,
        outcome: analysis.outcome,
        is_spam: analysis.is_spam,
        extracted_data: {
          ...call.extracted_data,
          analysis: { ...analysis, model: usedModel ? deps.summaryModel : 'heuristic' },
          lead: analysis.lead,
          open_questions: analysis.open_questions.length ? analysis.open_questions : openQs,
        },
        postcall_status: 'done',
      },
    );
    await sendCallAlert(svc, org, call, leadAfter, analysis, showings);
    log.info({ outcome: analysis.outcome, score: analysis.score }, 'post-call complete');
    return { status: 'done' };
  } catch (err) {
    log.error({ err: String(err) }, 'post-call persistence failed');
    await svc.store.update('calls', { id: callId }, { postcall_status: 'failed' });
    await notifyAgent(
      svc,
      org,
      'call_summary',
      `Call from ${call.from_number ?? 'unknown number'}`,
      'A call came in. The AI summary failed but the transcript and recording are saved in your dashboard.',
      callId,
    ).catch(() => undefined);
    return { status: 'failed' };
  }
}

async function sendCallAlert(
  svc: Services,
  org: Organization,
  call: Call,
  lead: Lead | null,
  a: PostCallAnalysis,
  showings: Showing[],
) {
  const who = lead?.name ?? call.from_number ?? 'Unknown caller';
  const parts = [
    `${who}${lead?.name && call.from_number ? ` (${call.from_number})` : ''}: ${a.summary.split('. ')[0]?.replace(/\.$/, '')}.`,
    `Score: ${a.score.toUpperCase()} — ${a.score_reason}`,
    showings.length
      ? `Showing booked: ${showings.map((s) => DateTime.fromISO(s.starts_at, { zone: org.timezone }).toFormat("ccc LLL d 'at' h:mm a")).join(', ')}`
      : '',
    a.open_questions.length ? `Open questions: ${a.open_questions.join('; ')}` : '',
    `Next: ${a.recommended_next_action}`,
  ].filter(Boolean);
  await notifyAgent(
    svc,
    org,
    'call_summary',
    `${a.score === 'hot' ? '🔥 ' : ''}New call: ${who}`,
    parts.join('\n'),
    call.id,
  );
}
