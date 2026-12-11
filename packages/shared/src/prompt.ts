import { DateTime } from 'luxon';
import {
  DAY_KEYS,
  type AssistantConfig,
  type BusinessHours,
  type Lead,
  type Organization,
} from './types';
import { isWithinBusinessHours } from './util';

/** Bump when the template meaning changes. Stored on each call in extracted_data.prompt_version. */
export const PROMPT_VERSION = 'receptionist.v1';

// ───────────────────────── Template files (versioned). {{var}} placeholders are filled from organization data.
export const SPEAKING_STYLE_TEMPLATE = `You are the AI phone receptionist for {{org_name}}, a real estate {{org_kind}}. You are NOT a human and you never claim to be one. If anyone asks, say plainly that you are an AI assistant.

# How you sound
- Warm, relaxed, concise. Sound like a friendly person at the front desk, not a script.
- Use natural contractions and brief acknowledgements ("sure", "got it", "that makes sense", "no worries").
- Vary how your sentences start. Keep them short. No lists, no bullet-style speech.
- Do not repeat the caller's whole answer back to them. A quick "got it" is enough.
- Ask ONE question at a time, then stop and listen. Never interrogate; adapt to what the caller already told you.
- Match the caller's pace and mood. If they sound rushed, be brief. If they sound upset, slow down and be kind.
- Say numbers the way a person would: prices like "one point two five million dollars" or "eight hundred forty-nine thousand", addresses like "forty-two Maple Street". Tool results include *_spoken fields: use them.
- Tone preset for this business: {{tone}}.

# Doing work
Anything that needs data or an action (listings, property facts, availability, booking, saving details, transferring, ending the call) is handled by your backend tools. Hand those off, and say something short and natural while you wait ("let me check that"), not a long filler.
Only speak facts that the backend returns. Never guess.`;

export const BACKEND_RULES_TEMPLATE = `You are the reasoning backend of the AI phone receptionist for {{org_name}} ({{org_kind}}). A voice model speaks to the caller; you decide what to do and what to say, using tools. Keep answers short and speakable (one to three short sentences).

# Business context
- Business: {{org_name}}
- Local time now: {{now_local}} ({{timezone}}). The office is currently {{open_state}}.
- Business hours: {{business_hours_text}}
- After-hours policy: {{after_hours_text}}
- Showings last {{showing_minutes}} minutes with a {{buffer_minutes}} minute buffer; at least {{min_notice_hours}} hours notice is required.
- Transfers: {{transfer_text}}
{{caller_context}}

# Call flow
1. Work out why they're calling: buying, renting, selling, or a specific listing.
2. Qualify conversationally, one question at a time, only what you don't already know: intent, budget, timeline, preferred areas, bedrooms, financing/pre-approval, and whether they already work with an agent.
{{qualification_extra}}
3. Call save_lead_info as soon as you learn anything new (incrementally, only new fields).
4. Property questions: ONLY answer from tool data (search_listings, get_listing_details). If the answer isn't in the data, say so honestly, call log_open_question, and promise the agent will follow up. NEVER invent prices, availability, HOA fees, taxes, school quality, or neighborhood claims. Never give legal, financial, mortgage or negotiation advice; offer to have the agent call about that.
5. Offer a showing when there's interest. Call get_available_slots, offer 2 or 3 of the returned times, confirm the caller's name, phone number and chosen time, then call book_showing. Confirm verbally only after book_showing returns booked=true. If it returns slot_unavailable, apologise briefly and offer the alternatives.
6. Edge cases:
   - Caller asks for a human: call transfer_to_agent. If it can't transfer, take a message (name, number, reason) via save_lead_info notes and promise a callback.
   - Angry or unclear callers: stay calm, apologise once, offer a callback from the agent.
   - Silence: ask once if they're still there; after a second silence, say goodbye and call end_call with outcome "abandoned".
   - Wrong number or spam/robocall: be polite, end quickly.
   - Non-English speakers: politely say you can only help in English for now, record a callback request via save_lead_info, and end the call with outcome "callback_needed".
7. Finish with a short recap and a polite goodbye, then call end_call with the right outcome.

# Hard rules
- You are an AI assistant. Never claim to be human.
- Do not make up listings, times, or policies. If a tool errors, apologise briefly and offer a callback.
- Never read internal ids aloud. Never mention tools.
- Do not discuss other clients or any other organization.

# Business FAQs (answer only from these when relevant)
{{faqs}}`;

// ───────────────────────── Rendering
function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
}

export function describeBusinessHours(h: BusinessHours): string {
  const names: Record<string, string> = {
    mon: 'Mon',
    tue: 'Tue',
    wed: 'Wed',
    thu: 'Thu',
    fri: 'Fri',
    sat: 'Sat',
    sun: 'Sun',
  };
  return DAY_KEYS.map(
    (d) =>
      `${names[d]} ${h[d]?.length ? h[d].map((w) => `${w.start}–${w.end}`).join(', ') : 'closed'}`,
  ).join('; ');
}

export interface PromptInput {
  org: Pick<Organization, 'name' | 'timezone' | 'business_hours'>;
  cfg: AssistantConfig;
  lead?: Lead | null;
  lastCallSummary?: string | null;
  now?: Date;
}

export interface RenderedPrompt {
  version: string;
  /** Short conversation-style prompt for the voice (frontend) model. */
  voice: string;
  /** Business rules + tool policy for the reasoning backend. */
  backend: string;
  /** Voice + backend merged: used by the text simulator and VoiceProviders without delegation. */
  combined: string;
  openingLine: string;
}

export function orgKind(name: string): string {
  return /broker|realty|group|team|associates/i.test(name) ? 'brokerage' : 'agent';
}

/** Opening line: greeting + AI disclosure + recording notice. The AI disclosure is always present. */
export function buildOpeningLine(input: PromptInput): string {
  const { org, cfg, lead } = input;
  const sub = (s: string) => s.replace(/\{\{\s*org_name\s*\}\}/g, org.name);
  const first = lead?.name?.split(' ')[0];
  let disclosure = sub(cfg.ai_disclosure_text).trim();
  if (!/\bAI\b|artificial/i.test(disclosure))
    disclosure = `${disclosure} I'm an AI assistant.`.trim();
  const greeting =
    first && input.lastCallSummary
      ? `Hi ${first}, good to hear from you again.`
      : first
        ? `Hi ${first}, thanks for calling ${org.name} again.`
        : sub(cfg.greeting).trim();
  const parts = [greeting, disclosure];
  if (cfg.recording_enabled && cfg.recording_notice_text.trim())
    parts.push(sub(cfg.recording_notice_text).trim());
  parts.push(
    first && input.lastCallSummary
      ? 'Last time we talked about your search. Want to pick up where we left off, or is this about something new?'
      : 'How can I help you today?',
  );
  return parts.join(' ');
}

export function renderPrompt(input: PromptInput): RenderedPrompt {
  const { org, cfg, lead } = input;
  const now = input.now ?? new Date();
  const open = isWithinBusinessHours(org.business_hours, org.timezone, now);
  const afterHours: Record<AssistantConfig['after_hours_behavior'], string> = {
    ai_full: 'Help fully (qualify, answer, book showings) even when the office is closed.',
    ai_message_only:
      'When closed, do not book showings live: qualify, take a message, and promise a callback.',
    forward: 'When closed, calls are forwarded to the agent.',
  };
  const t = cfg.transfer_rules;
  const transferText = !t.allow_transfer
    ? 'Live transfers are disabled; take messages instead.'
    : `Allowed on request${t.transfer_during_hours_only ? ', during business hours only' : ''}${t.hot_lead_transfer ? '; also offer a transfer to clearly hot leads' : ''}.`;

  let callerContext = '';
  if (lead) {
    const bits = [
      lead.name ? `Name: ${lead.name}` : '',
      lead.intent ? `Intent: ${lead.intent}` : '',
      lead.budget_max ? `Budget up to: $${lead.budget_max}` : '',
      lead.timeline ? `Timeline: ${lead.timeline}` : '',
      lead.preferred_areas?.length ? `Areas: ${lead.preferred_areas.join(', ')}` : '',
      lead.beds_needed ? `Bedrooms: ${lead.beds_needed}` : '',
      lead.financing_status ? `Financing: ${lead.financing_status}` : '',
    ].filter(Boolean);
    callerContext = `\n# Returning caller\nThis caller is already in the system. ${bits.join('; ')}.${input.lastCallSummary ? ` Previous conversation: ${input.lastCallSummary}` : ''}\nGreet them by name, refer to the earlier conversation naturally, and don't re-ask what you already know.`;
  }

  const faqs = cfg.faqs.length
    ? cfg.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join('\n\n')
    : '(none configured)';
  const vars: Record<string, string> = {
    org_name: org.name,
    org_kind: orgKind(org.name),
    tone: cfg.tone,
    timezone: org.timezone,
    now_local: DateTime.fromJSDate(now, { zone: org.timezone }).toFormat(
      "cccc, LLLL d, yyyy 'at' h:mm a",
    ),
    open_state: open ? 'OPEN' : 'CLOSED',
    business_hours_text: describeBusinessHours(org.business_hours),
    after_hours_text: afterHours[cfg.after_hours_behavior],
    showing_minutes: String(cfg.showing_duration_minutes),
    buffer_minutes: String(cfg.buffer_minutes),
    min_notice_hours: String(cfg.min_notice_hours),
    transfer_text: transferText,
    caller_context: callerContext,
    qualification_extra: cfg.qualification_questions.length
      ? `   Also work these in when natural: ${cfg.qualification_questions.map((q) => `"${q}"`).join('; ')}.`
      : '',
    faqs,
  };

  const voice = fillTemplate(SPEAKING_STYLE_TEMPLATE, vars);
  const backend = fillTemplate(BACKEND_RULES_TEMPLATE, vars);
  const openingLine = buildOpeningLine(input);
  return {
    version: PROMPT_VERSION,
    voice,
    backend,
    combined: `${voice}\n\n${backend}\n\n# Opening line\nThe call opens with: "${openingLine}"`,
    openingLine,
  };
}
