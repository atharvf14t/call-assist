import type { Embedder } from './embeddings';
import type { Services } from './integrations';
import type { LlmClient, ResponseItem } from './llm';
import { renderPrompt, type RenderedPrompt } from './prompt';
import { repo } from './store';
import {
  TOOL_DEFS,
  executeTool,
  newCallState,
  type CallState,
  type ToolContext,
  type ToolHooks,
} from './tools';
import type { Lead } from './types';

export async function loadCallerContext(
  svc: Services,
  orgId: string,
  phone: string | null,
): Promise<{ lead: Lead | null; lastCallSummary: string | null }> {
  if (!phone) return { lead: null, lastCallSummary: null };
  const lead = await repo.leadByPhone(svc.store, orgId, phone);
  if (!lead) return { lead: null, lastCallSummary: null };
  const prior = await svc.store.select('calls', {
    where: { organization_id: orgId, lead_id: lead.id },
    orderBy: ['started_at', 'desc'],
    limit: 3,
  });
  const last = prior.find((c) => c.summary);
  return { lead, lastCallSummary: last?.summary ?? null };
}

export interface TraceEntry {
  tool: string;
  args: unknown;
  result: unknown;
}

export interface AssistantReply {
  text: string;
  trace: TraceEntry[];
  ended: boolean;
}

export interface AssistantSession {
  readonly prompt: RenderedPrompt;
  readonly state: CallState;
  readonly ctx: ToolContext;
  reply(callerText: string): Promise<AssistantReply>;
}

export interface StartSessionInput {
  svc: Services;
  llm: LlmClient;
  embedder: Embedder;
  orgId: string;
  callId: string | null;
  callerPhone: string | null;
  textModel: string;
  hooks?: ToolHooks;
  now?: () => Date;
}

/** Text-mode assistant: the same prompt + the same tool handlers as the phone path. */
export async function startAssistantSession(i: StartSessionInput): Promise<AssistantSession> {
  const [org, cfg] = await Promise.all([
    repo.org(i.svc.store, i.orgId),
    repo.config(i.svc.store, i.orgId),
  ]);
  if (!org || !cfg) throw new Error('Organization or assistant configuration missing');
  const { lead, lastCallSummary } = await loadCallerContext(i.svc, i.orgId, i.callerPhone);
  const prompt = renderPrompt({ org, cfg, lead, lastCallSummary, now: i.now?.() });
  const state = newCallState(lead?.id ?? null);
  const ctx: ToolContext = {
    svc: i.svc,
    embedder: i.embedder,
    orgId: i.orgId,
    callId: i.callId,
    callerPhone: i.callerPhone,
    state,
    hooks: i.hooks ?? {},
    now: i.now,
  };
  const brain: Brain = i.llm.mock
    ? new MockBrain(ctx)
    : new LlmBrain(i.llm, i.textModel, prompt, ctx);
  return {
    prompt,
    state,
    ctx,
    reply: (t) => brain.reply(t),
  };
}

interface Brain {
  reply(text: string): Promise<AssistantReply>;
}

class LlmBrain implements Brain {
  private history: ResponseItem[] = [];
  constructor(
    private llm: LlmClient,
    private model: string,
    private prompt: RenderedPrompt,
    private ctx: ToolContext,
  ) {
    this.history.push({
      role: 'assistant',
      content: this.prompt.openingLine,
    } as unknown as ResponseItem);
  }

  async reply(text: string): Promise<AssistantReply> {
    this.history.push({ role: 'user', content: text } as unknown as ResponseItem);
    const trace: TraceEntry[] = [];
    for (let round = 0; round < 6; round++) {
      const res = await this.llm.respond({
        model: this.model,
        instructions: this.prompt.combined,
        input: this.history,
        tools: TOOL_DEFS,
      });
      this.history.push(...res.output);
      if (!res.functionCalls.length) return { text: res.text, trace, ended: this.ctx.state.ended };
      for (const fc of res.functionCalls) {
        const result = await executeTool(this.ctx, fc.name, fc.arguments);
        trace.push({ tool: fc.name, args: safeParse(fc.arguments), result });
        this.history.push({
          type: 'function_call_output',
          call_id: fc.call_id,
          output: JSON.stringify(result),
        });
      }
    }
    return {
      text: "Sorry, give me one moment — I'll have the agent follow up with you directly.",
      trace,
      ended: false,
    };
  }
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

// ═════════════════════════════ Mock brain: deterministic, rule-based, but drives the REAL tool handlers.
const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, studio: 0 };

class MockBrain implements Brain {
  private listingId: string | null = null;
  private listingAddress = '';
  private offered: { starts_at: string; label: string }[] = [];
  private name: string | null = null;
  private phone: string | null = null;
  private awaiting: 'none' | 'slot' | 'name' | 'phone' | 'confirm_time' = 'none';
  private chosen: string | null = null;
  constructor(private ctx: ToolContext) {}

  private async tool(trace: TraceEntry[], tool: string, args: Record<string, unknown>) {
    const result = await executeTool(this.ctx, tool, args);
    trace.push({ tool, args, result });
    return result as Record<string, unknown>;
  }

  async reply(text: string): Promise<AssistantReply> {
    const t = text.toLowerCase();
    const trace: TraceEntry[] = [];
    const say = (s: string): AssistantReply => ({ text: s, trace, ended: this.ctx.state.ended });

    // — extract lead facts the caller volunteered
    const patch: Record<string, unknown> = {};
    const nameM = text.match(
      /(?:my name is|this is|i'm|i am|it's)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/,
    );
    if (nameM && !/looking|calling|interested|just|trying/i.test(nameM[1]!)) {
      this.name = nameM[1]!;
      patch.name = this.name;
    }
    if (/\b(rent|renting|lease)\b/.test(t)) patch.intent = 'rent';
    else if (/\b(buy|buying|purchase|house hunting)\b/.test(t)) patch.intent = 'buy';
    else if (/\b(sell|selling|list my)\b/.test(t)) patch.intent = 'sell';
    const budgetM =
      t.match(/\$?\s?(\d+(?:\.\d+)?)\s?(k|m|million|thousand)\b/) ??
      t.match(/\$\s?(\d{2,3}(?:,\d{3})+)/);
    let budget: number | null = null;
    if (budgetM) {
      const n = Number(String(budgetM[1]).replace(/,/g, ''));
      const unit = budgetM[2];
      budget =
        unit === 'k' || unit === 'thousand'
          ? n * 1000
          : unit === 'm' || unit === 'million'
            ? n * 1_000_000
            : n;
      patch.budget_max = budget;
    }
    const bedsM = t.match(/(\d|one|two|three|four|five|studio)[\s-]*(?:bed|br\b|bedroom)/);
    let beds: number | null = null;
    if (bedsM) {
      beds = Number(bedsM[1]) || WORD_NUM[bedsM[1]!] || null;
      if (beds != null) patch.beds_needed = beds;
    }
    const timeM = t.match(
      /(within|in|next)\s+(?:the\s+)?(?:next\s+)?(\w+\s+(?:weeks?|months?))|asap|as soon as possible|this (?:month|week)/,
    );
    if (timeM) patch.timeline = timeM[0];
    if (/pre-?approved/.test(t)) patch.financing_status = 'pre-approved';
    if (/\bcash\b/.test(t)) patch.financing_status = 'cash buyer';
    if (/(already|have|working with).*(agent|realtor)/.test(t))
      patch.has_agent = !/(don't|do not|no)\b.*(agent|realtor)/.test(t);
    const phoneM = text.match(/(\+?\d[\d\s().-]{8,}\d)/);
    if (phoneM) {
      this.phone = phoneM[1]!.replace(/[\s().-]/g, '');
      patch.phone = this.phone;
    }
    const hoodM = text.match(/\b(?:in|near|around)\s+([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)/);
    if (hoodM) patch.preferred_areas = [hoodM[1]!];
    if (Object.keys(patch).length) await this.tool(trace, 'save_lead_info', patch);

    // — human / goodbye
    if (/\b(human|real person|speak to (?:the )?agent|representative|talk to someone)\b/.test(t)) {
      const r = await this.tool(trace, 'transfer_to_agent', { reason: 'Caller asked for a human' });
      return say(
        r.transferred
          ? 'Of course, one moment while I connect you.'
          : "I can't connect you right now, but I'll make sure the agent calls you back. What's the best number?",
      );
    }
    if (/\b(bye|goodbye|that's all|that is all|nothing else|no thanks|that's it)\b/.test(t)) {
      await this.tool(trace, 'end_call', {
        outcome:
          this.ctx.state.outcome ??
          (this.ctx.state.openQuestions.length ? 'callback_needed' : 'info_provided'),
      });
      return say(
        this.ctx.state.showingIds.length
          ? "You're all set. You'll get a text confirmation shortly. Thanks so much for calling, have a great day!"
          : "Sounds good. The agent will follow up with anything we couldn't cover. Thanks for calling, take care!",
      );
    }

    // — booking sub-flow
    if (this.awaiting === 'slot' && this.offered.length) {
      const idx = /\b(first|1st|one|1)\b/.test(t)
        ? 0
        : /\b(second|2nd|two|2)\b/.test(t)
          ? 1
          : /\b(third|3rd|three|3)\b/.test(t)
            ? 2
            : /\b(yes|sure|works|sounds good|that one|okay|ok)\b/.test(t)
              ? 0
              : -1;
      const byLabel = this.offered.findIndex((o) =>
        o.label
          .toLowerCase()
          .split(' ')
          .some((w) => w.length > 3 && t.includes(w)),
      );
      const pick = byLabel >= 0 ? byLabel : idx;
      if (pick >= 0 && this.offered[pick]) {
        this.chosen = this.offered[pick]!.starts_at;
        this.awaiting = this.name
          ? (this.phone ?? this.ctx.callerPhone)
            ? 'confirm_time'
            : 'phone'
          : 'name';
        if (this.awaiting === 'name')
          return say(
            `${this.offered[pick]!.label}, perfect. Can I get your full name for the booking?`,
          );
        if (this.awaiting === 'phone')
          return say('And what is the best number to text the confirmation to?');
      } else return say('Which of those works best for you?');
    } else if (this.awaiting === 'name' && this.name)
      this.awaiting = (this.phone ?? this.ctx.callerPhone) ? 'confirm_time' : 'phone';
    else if (this.awaiting === 'phone' && this.phone) this.awaiting = 'confirm_time';
    else if (this.awaiting === 'name')
      return say('Sorry, I missed that. What name should I put the showing under?');
    else if (this.awaiting === 'phone')
      return say('Sorry, could you repeat the best phone number for the confirmation?');

    if (this.awaiting === 'confirm_time' && this.chosen && this.listingId) {
      const r = await this.tool(trace, 'book_showing', {
        listing_id: this.listingId,
        starts_at: this.chosen,
        name: this.name ?? 'Caller',
        phone: this.phone ?? this.ctx.callerPhone ?? '',
      });
      this.awaiting = 'none';
      if (r.booked)
        return say(
          `You're all set, ${r.when} at ${this.listingAddress}. I just texted you the confirmation. Anything else I can help with?`,
        );
      const alts = ((r.alternatives as { starts_at: string; label: string }[]) ?? []).slice(0, 2);
      if (alts.length) {
        this.offered = alts;
        this.awaiting = 'slot';
        return say(
          `Sorry, that time just got taken. I do have ${alts.map((a) => a.label).join(' or ')}. Which works?`,
        );
      }
      return say(
        "I wasn't able to lock that in, so I'll have the agent call you to schedule. Is that okay?",
      );
    }

    // — showing request
    if (
      /\b(show|tour|see it|visit|viewing|book|schedule|stop by|come by)\b/.test(t) &&
      this.listingId
    ) {
      const r = await this.tool(trace, 'get_available_slots', { listing_id: this.listingId });
      const slots = (r.slots as { starts_at: string; label: string }[]) ?? [];
      if (!slots.length)
        return say(
          "I'm not seeing openings this week, but I'll have the agent reach out with times. Does that work?",
        );
      this.offered = slots;
      this.awaiting = 'slot';
      return say(`Sure. I have ${slots.map((s) => s.label).join(', or ')}. Which works best?`);
    }

    // — property question about the current listing
    if (
      this.listingId &&
      /\b(hoa|pet|dog|cat|parking|garage|year|built|sqft|square|size|lot|school|tax|taxes|commute|bath|bed|price|cost|amenit|neighbou?r|safe|crime|negotiat|offer)\b/.test(
        t,
      )
    ) {
      const d = await this.tool(trace, 'get_listing_details', { listing_id: this.listingId });
      const unknown = (d.unknown_fields as string[]) ?? [];
      const ask = (re: RegExp, fact: string | null, label: string, field?: string) => {
        if (!re.test(t)) return null;
        return fact && !(field && unknown.includes(field)) ? fact : label;
      };
      const answers = [
        ask(
          /hoa/,
          d.hoa_fees_monthly != null ? `The HOA is ${d.hoa_fees_monthly} dollars a month.` : null,
          '',
          'hoa_fees',
        ),
        ask(
          /pet|dog|cat/,
          d.pet_policy ? `On pets, ${String(d.pet_policy).toLowerCase()}` : null,
          '',
          'pet_policy',
        ),
        ask(
          /parking|garage/,
          d.parking ? `For parking, ${String(d.parking).toLowerCase()}.` : null,
          '',
          'parking',
        ),
        ask(
          /year|built/,
          d.year_built ? `It was built in ${d.year_built}.` : null,
          '',
          'year_built',
        ),
        ask(/sqft|square|size/, d.sqft ? `It's about ${d.sqft} square feet.` : null, '', 'sqft'),
        ask(/price|cost/, `It's listed at ${d.price_spoken}.`, ''),
        ask(/\bbath/, d.baths ? `It has ${d.baths} baths.` : null, ''),
        ask(/\bbed/, d.beds != null ? `It has ${d.beds} bedrooms.` : null, ''),
      ].filter((x): x is string => Boolean(x));
      if (
        /\b(school|tax|taxes|commute|safe|crime|negotiat|offer)\b/.test(t) ||
        answers.length === 0 ||
        (/hoa|pet|parking|year|sqft/.test(t) && answers.some((a) => a === ''))
      ) {
        if (
          /\b(school|tax|taxes|commute|safe|crime|negotiat|offer)\b/.test(t) ||
          answers.some((a) => a === '') ||
          answers.length === 0
        ) {
          await this.tool(trace, 'log_open_question', {
            question: text,
            listing_id: this.listingId,
          });
          const known = answers.filter(Boolean).join(' ');
          return say(
            `${known} I don't have that detail in the listing information, so I've noted it and the agent will follow up with you. Would you like to see it in person?`.trim(),
          );
        }
      }
      return say(`${answers.join(' ')} Want me to find you a time to see it?`);
    }

    // — search
    if (
      !this.listingId ||
      /\b(something else|other|another|different)\b/.test(t) ||
      patch.beds_needed ||
      patch.preferred_areas
    ) {
      const lt =
        (patch.intent as string) === 'rent' || /\b(rent|renting|lease)\b/.test(t)
          ? 'rent'
          : undefined;
      const r = await this.tool(trace, 'search_listings', {
        query: text,
        ...(lt ? { listing_type: lt } : {}),
        ...(budget ? { max_price: budget } : {}),
        ...(beds ? { min_beds: beds } : {}),
      });
      const results =
        (r.results as {
          listing_id: string;
          address_spoken: string;
          address: string;
          price_spoken: string;
          beds: number;
          baths: number;
          neighborhood: string;
        }[]) ?? [];
      if (results[0]) {
        this.listingId = results[0].listing_id;
        this.listingAddress = results[0].address;
        return say(
          `I've got a nice one at ${results[0].address_spoken} in ${results[0].neighborhood}. It's ${results[0].beds} bed, ${results[0].baths} bath, listed at ${results[0].price_spoken}. Want to hear more or see it in person?`,
        );
      }
      return say(
        "I'm not finding an exact match right now. Can I grab a few details so the agent can send you options? What's your rough budget?",
      );
    }
    return say(
      'Got it. What would you like to know about it, or should I look for a time to see it?',
    );
  }
}
