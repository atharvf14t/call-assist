import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import type { Embedder } from './embeddings';
import { notifyAgent, notifyLead, type Services } from './integrations';
import {
  computeSlots,
  isSlotBookable,
  overlaps,
  parseRangeInput,
  pickSpreadSlots,
  formatSlotLabel,
  type SlotParams,
} from './slots';
import { UniqueViolationError, repo } from './store';
import type { AssistantConfig, CallOutcome, Lead, Listing, Organization } from './types';
import { isWithinBusinessHours, normalizePhone, spokenAddress, spokenPrice } from './util';

// ═════════════════════════════ Tool definitions (JSON schema; shared by GPT-Live, Realtime and the text simulator)
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

export const TOOL_DEFS: ToolDef[] = [
  {
    name: 'search_listings',
    description:
      "Search the agent's own active listings. Use structured filters and/or a natural-language query (e.g. 'quiet two bedroom near the park, pet friendly'). Returns the top 3 matches with key facts. This is the ONLY source of property facts. Filters are hard limits: only pass a filter the caller actually stated, and for 'around $X' leave a margin (about 15%) rather than using X as an exact cap.",
    parameters: {
      type: 'object',
      properties: {
        query: str('Natural-language description of what the caller wants'),
        listing_type: { type: 'string', enum: ['sale', 'rent'] },
        property_type: str('apartment, condo, house, townhouse, etc.'),
        min_price: num('Minimum price in dollars'),
        max_price: num('Maximum price in dollars'),
        min_beds: num('Minimum bedrooms'),
        city: str('City name'),
        neighborhood: str('Neighborhood name'),
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_listing_details',
    description:
      'Get every stored fact about one listing. Fields that are null are NOT known: say so and log an open question.',
    parameters: {
      type: 'object',
      properties: { listing_id: str('Listing id from search_listings') },
      required: ['listing_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'save_lead_info',
    description:
      'Save what the caller has told you so far. Call this incrementally, as soon as you learn something new, with only the fields you just learned.',
    parameters: {
      type: 'object',
      properties: {
        name: str('Caller full name'),
        email: str('Email address'),
        phone: str('Callback phone number (only if different from caller ID)'),
        intent: { type: 'string', enum: ['buy', 'rent', 'sell', 'browsing'] },
        budget_min: num('Minimum budget in dollars'),
        budget_max: num('Maximum budget in dollars'),
        timeline: str('When they want to move, e.g. "within 2 months"'),
        preferred_areas: { type: 'array', items: { type: 'string' } },
        beds_needed: num('Bedrooms needed'),
        financing_status: str('pre-approved, cash buyer, needs lender, renting, unknown...'),
        has_agent: { type: 'boolean', description: 'Do they already work with another agent?' },
        notes: str('Anything else useful for the agent'),
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_available_slots',
    description:
      "Get real open showing times for a listing from the agent's calendar. Returns up to 3 spread-out options. Never invent times.",
    parameters: {
      type: 'object',
      properties: {
        listing_id: str('Listing id'),
        from: str('ISO date or datetime (org timezone). Defaults to now.'),
        to: str('ISO date or datetime (org timezone). Defaults to 7 days after from.'),
      },
      required: ['listing_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'book_showing',
    description:
      'Book a showing after the caller has confirmed the exact time, their name and their phone number. Creates the calendar event and sends confirmations. Safe to retry.',
    parameters: {
      type: 'object',
      properties: {
        listing_id: str('Listing id'),
        starts_at: str('Exact ISO start time exactly as returned by get_available_slots'),
        name: str('Caller full name'),
        phone: str('Caller phone number'),
        email: str('Caller email (optional)'),
      },
      required: ['listing_id', 'starts_at', 'name', 'phone'],
      additionalProperties: false,
    },
  },
  {
    name: 'log_open_question',
    description:
      'Record a question you could not answer from the listing data so the agent can follow up. Then tell the caller honestly that the agent will get back to them.',
    parameters: {
      type: 'object',
      properties: {
        question: str('The caller question, verbatim-ish'),
        listing_id: str('Related listing id, if any'),
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'transfer_to_agent',
    description:
      'Transfer the live call to the agent when the caller asks for a human (subject to transfer rules). If it returns transferred=false, take a message instead.',
    parameters: {
      type: 'object',
      properties: { reason: str('Why the caller wants to be transferred') },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'end_call',
    description:
      'Hang up politely once the conversation is finished and you have said goodbye. Provide the outcome.',
    parameters: {
      type: 'object',
      properties: {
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
      },
      required: ['outcome'],
      additionalProperties: false,
    },
  },
];

// ═════════════════════════════ Context
export interface CallState {
  leadId: string | null;
  outcome: CallOutcome | null;
  showingIds: string[];
  openQuestions: string[];
  transferred: boolean;
  ended: boolean;
  /** listings the caller has discussed (for assigned_listing_ids) */
  discussedListingIds: Set<string>;
}

export interface ToolHooks {
  /** Perform the actual transfer on the telephony leg. */
  transfer?: (reason: string, forwardTo: string) => Promise<void>;
  endCall?: (outcome: CallOutcome) => Promise<void>;
  event?: (type: string, payload: Record<string, unknown>) => Promise<void> | void;
}

export interface ToolContext {
  svc: Services;
  embedder: Embedder;
  orgId: string;
  callId: string | null;
  callerPhone: string | null;
  state: CallState;
  hooks: ToolHooks;
  now?: () => Date;
}

export function newCallState(leadId: string | null = null): CallState {
  return {
    leadId,
    outcome: null,
    showingIds: [],
    openQuestions: [],
    transferred: false,
    ended: false,
    discussedListingIds: new Set(),
  };
}

// ═════════════════════════════ Arg schemas
const optNum = z.coerce.number().finite().optional();
const searchArgs = z.object({
  query: z.string().optional(),
  listing_type: z.enum(['sale', 'rent']).optional(),
  property_type: z.string().optional(),
  min_price: optNum,
  max_price: optNum,
  min_beds: optNum,
  city: z.string().optional(),
  neighborhood: z.string().optional(),
});
const saveLeadArgs = z.object({
  name: z.string().min(1).max(120).optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  intent: z.enum(['buy', 'rent', 'sell', 'browsing']).optional(),
  budget_min: optNum,
  budget_max: optNum,
  timeline: z.string().max(200).optional(),
  preferred_areas: z.array(z.string()).optional(),
  beds_needed: optNum,
  financing_status: z.string().max(200).optional(),
  has_agent: z.boolean().optional(),
  notes: z.string().max(2000).optional(),
});
const slotsArgs = z.object({
  listing_id: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
});
const bookArgs = z.object({
  listing_id: z.string(),
  starts_at: z.string(),
  name: z.string().min(1),
  phone: z.string().min(7),
  email: z.string().email().optional(),
});
const openQArgs = z.object({
  question: z.string().min(2).max(1000),
  listing_id: z.string().optional(),
});
const transferArgs = z.object({ reason: z.string().min(1).max(500) });
const endArgs = z.object({
  outcome: z.enum([
    'showing_booked',
    'info_provided',
    'callback_needed',
    'transferred',
    'voicemail',
    'abandoned',
  ]),
});

// ═════════════════════════════ Helpers
function listingFacts(l: Listing, brief = true) {
  const base = {
    listing_id: l.id,
    address: l.address,
    address_spoken: spokenAddress(l.address),
    neighborhood: l.neighborhood,
    city: l.city,
    price: l.price,
    price_spoken: spokenPrice(l.price, l.listing_type),
    listing_type: l.listing_type,
    property_type: l.property_type,
    beds: l.beds,
    baths: l.baths,
    sqft: l.sqft,
    status: l.status,
  };
  if (brief) return base;
  return {
    ...base,
    lot_size_sqft: l.lot_size,
    year_built: l.year_built,
    hoa_fees_monthly: l.hoa_fees,
    parking: l.parking,
    pet_policy: l.pet_policy,
    amenities: l.amenities,
    description: l.description,
    unknown_fields: (
      [
        'lot_size',
        'year_built',
        'hoa_fees',
        'parking',
        'pet_policy',
        'sqft',
        'description',
      ] as const
    ).filter((k) => l[k] == null || l[k] === ''),
  };
}

async function loadOrg(ctx: ToolContext): Promise<{ org: Organization; cfg: AssistantConfig }> {
  const [org, cfg] = await Promise.all([
    repo.org(ctx.svc.store, ctx.orgId),
    repo.config(ctx.svc.store, ctx.orgId),
  ]);
  if (!org || !cfg) throw new Error('Organization or assistant configuration not found');
  return { org, cfg };
}

async function emit(ctx: ToolContext, type: string, payload: Record<string, unknown>) {
  await ctx.hooks.event?.(type, payload);
}

async function ensureLead(ctx: ToolContext, patch: Partial<Lead> = {}): Promise<Lead> {
  const { store } = ctx.svc;
  let lead: Lead | null = null;
  if (ctx.state.leadId) lead = await repo.lead(store, ctx.orgId, ctx.state.leadId);
  if (!lead && ctx.callerPhone) lead = await repo.leadByPhone(store, ctx.orgId, ctx.callerPhone);
  if (!lead) {
    lead = await store.insert('leads', {
      organization_id: ctx.orgId,
      phone: ctx.callerPhone,
      stage: 'new',
      source: 'phone',
      preferred_areas: [],
      assigned_listing_ids: [],
      is_spam: false,
      ...patch,
    } as Partial<Lead>);
  }
  ctx.state.leadId = lead.id;
  if (ctx.callId) await store.update('calls', { id: ctx.callId }, { lead_id: lead.id });
  return lead;
}

// ═════════════════════════════ Handlers
export type ToolResult = Record<string, unknown>;

async function searchListings(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = searchArgs.parse(raw);
  const { store } = ctx.svc;
  const where: Record<string, unknown> = { organization_id: ctx.orgId, status: 'active' };
  if (a.listing_type) where.listing_type = a.listing_type;
  const all = await store.select('listings', { where });
  // "Austin, TX" / "austin texas" should still match "Austin"; compare on the first place name only.
  const place = (s?: string) => (s ?? '').split(',')[0]!.trim().toLowerCase();
  const eq = (x: string | null, y?: string) => {
    const want = place(y);
    const have = (x ?? '').toLowerCase();
    return !want || (!!have && (have.includes(want) || want.includes(have)));
  };
  const filter = (f: {
    min_price?: number | null;
    max_price?: number | null;
    min_beds?: number | null;
    city?: string;
    neighborhood?: string;
    property_type?: string;
  }) =>
    all.filter(
      (l) =>
        (f.min_price == null || l.price >= f.min_price) &&
        (f.max_price == null || l.price <= f.max_price) &&
        (f.min_beds == null || (l.beds ?? 0) >= f.min_beds) &&
        eq(l.city, f.city) &&
        eq(l.neighborhood, f.neighborhood) &&
        eq(l.property_type, f.property_type),
    );
  let candidates = filter(a);
  // Callers say "around $600k": when strict filters find nothing, widen them and say so honestly.
  let relaxed = false;
  if (!candidates.length && all.length) {
    const wide = {
      min_price: a.min_price != null ? a.min_price * 0.75 : null,
      max_price: a.max_price != null ? a.max_price * 1.25 : null,
      city: a.city,
    };
    candidates = filter(wide);
    if (!candidates.length) candidates = filter({ min_price: null, max_price: null });
    relaxed = candidates.length > 0;
  }
  let ranked = candidates;
  if (a.query && candidates.length > 1) {
    const embedding = await ctx.embedder.embed(a.query);
    const matches = await store.matchListings(ctx.orgId, embedding, 10, {
      status: 'active',
      listing_type: a.listing_type ?? null,
      min_price: a.min_price ?? null,
      max_price: a.max_price ?? null,
      min_beds: a.min_beds ?? null,
      city: a.city ?? null,
      neighborhood: a.neighborhood ?? null,
    });
    const order = new Map(matches.map((m, i) => [m.id, i]));
    const scored = candidates
      .filter((l) => order.has(l.id))
      .sort((x, y) => order.get(x.id)! - order.get(y.id)!);
    // Listings missing an embedding still count; append them after the semantic matches.
    ranked = [...scored, ...candidates.filter((l) => !order.has(l.id))];
  } else {
    ranked = [...candidates].sort((x, y) => x.price - y.price);
  }
  const top = ranked.slice(0, 3);
  top.forEach((l) => ctx.state.discussedListingIds.add(l.id));
  await emit(ctx, 'tool', { name: 'search_listings', args: a, results: top.map((l) => l.address) });
  if (!top.length)
    return {
      results: [],
      note: 'No active listings match. Offer to take their details so the agent can follow up with options.',
    };
  return {
    results: top.map((l) => listingFacts(l)),
    ...(relaxed
      ? {
          closest_matches_only: true,
          note: "Nothing matched the caller's exact criteria. These are the closest active listings. Say clearly that they are close matches, not exact, and mention how they differ (price, bedrooms or area).",
        }
      : {}),
  };
}

async function getListingDetails(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const { listing_id } = z.object({ listing_id: z.string() }).parse(raw);
  const l = await repo.listing(ctx.svc.store, ctx.orgId, listing_id);
  if (!l) return { error: 'listing_not_found' };
  ctx.state.discussedListingIds.add(l.id);
  await emit(ctx, 'tool', { name: 'get_listing_details', listing: l.address });
  return listingFacts(l, false);
}

const LEAD_FIELDS = [
  'name',
  'email',
  'phone',
  'intent',
  'budget_min',
  'budget_max',
  'timeline',
  'preferred_areas',
  'beds_needed',
  'financing_status',
  'has_agent',
  'notes',
] as const;

async function saveLeadInfo(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = saveLeadArgs.parse(raw);
  const { store } = ctx.svc;
  const lead = await ensureLead(ctx);
  const patch: Partial<Lead> = {};
  const changed: Record<string, unknown> = {};
  for (const k of LEAD_FIELDS) {
    const v = a[k];
    if (v === undefined) continue;
    if (k === 'phone') {
      const p = normalizePhone(v as string);
      if (p && p !== lead.phone) {
        patch.phone = p;
        changed.phone = p;
      }
    } else if (k === 'preferred_areas') {
      const merged = [...new Set([...(lead.preferred_areas ?? []), ...(v as string[])])];
      if (merged.length !== (lead.preferred_areas ?? []).length) {
        patch.preferred_areas = merged;
        changed.preferred_areas = merged;
      }
    } else if (k === 'notes') {
      patch.notes = [lead.notes, v as string].filter(Boolean).join('\n');
      changed.notes = v;
    } else if (
      JSON.stringify((lead as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v)
    ) {
      (patch as Record<string, unknown>)[k] = v;
      changed[k] = v;
    }
  }
  const merged = { ...lead, ...patch };
  if (
    lead.stage === 'new' &&
    merged.intent &&
    (merged.budget_max || merged.budget_min || merged.timeline)
  )
    patch.stage = 'qualified';
  let saved = lead;
  if (Object.keys(patch).length)
    saved = (await store.update('leads', { id: lead.id }, patch))[0] ?? lead;
  if (Object.keys(changed).length)
    await emit(ctx, 'lead_update', { fields: changed, lead_id: lead.id });
  return {
    saved: true,
    fields_updated: Object.keys(changed),
    lead: Object.fromEntries(
      LEAD_FIELDS.map((k) => [k, (saved as unknown as Record<string, unknown>)[k] ?? null]),
    ),
  };
}

async function busyFor(ctx: ToolContext, rangeStart: Date, rangeEnd: Date) {
  const [calBusy, showings] = await Promise.all([
    ctx.svc.calendar.freeBusy(ctx.orgId, rangeStart, rangeEnd),
    ctx.svc.store.select('showings', {
      where: { organization_id: ctx.orgId, status: 'scheduled' },
      gte: { ends_at: rangeStart.toISOString() },
      lte: { starts_at: rangeEnd.toISOString() },
    }),
  ]);
  // Our own showings count as busy even if the calendar sync lags.
  return [...calBusy, ...showings.map((s) => ({ start: s.starts_at, end: s.ends_at }))];
}

async function getAvailableSlots(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = slotsArgs.parse(raw);
  const { org, cfg } = await loadOrg(ctx);
  const listing = await repo.listing(ctx.svc.store, ctx.orgId, a.listing_id);
  if (!listing) return { error: 'listing_not_found' };
  if (listing.status !== 'active')
    return {
      error: 'listing_not_available',
      note: `This listing is ${listing.status}; do not offer a showing.`,
    };
  const now = ctx.now?.() ?? new Date();
  const { start, end } = parseRangeInput({ from: a.from, to: a.to }, org.timezone, now);
  let busy;
  try {
    busy = await busyFor(ctx, start, end);
  } catch (err) {
    ctx.svc.log.error({ err: String(err) }, 'freeBusy failed');
    return {
      error: 'calendar_unavailable',
      note: 'Could not read the calendar. Do not offer times; promise a callback to schedule.',
    };
  }
  const all = computeSlots({
    timezone: org.timezone,
    businessHours: org.business_hours,
    rangeStart: start,
    rangeEnd: end,
    durationMinutes: cfg.showing_duration_minutes,
    bufferMinutes: cfg.buffer_minutes,
    minNoticeHours: cfg.min_notice_hours,
    busy,
    now,
  });
  const slots = pickSpreadSlots(all, org.timezone, 3);
  await emit(ctx, 'tool', {
    name: 'get_available_slots',
    listing: listing.address,
    offered: slots.map((s) => s.label),
  });
  if (!slots.length)
    return {
      slots: [],
      note: 'No openings in that range. Try a later date range or offer a callback.',
    };
  return { timezone: org.timezone, listing: listing.address, slots, total_open: all.length };
}

export function bookingKey(
  orgId: string,
  phone: string,
  listingId: string,
  startsAtIso: string,
): string {
  return createHash('sha256')
    .update(`${orgId}|${phone}|${listingId}|${startsAtIso}`)
    .digest('hex')
    .slice(0, 32);
}

async function bookShowing(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = bookArgs.parse(raw);
  const { store, calendar, log } = ctx.svc;
  const { org, cfg } = await loadOrg(ctx);
  const listing = await repo.listing(store, ctx.orgId, a.listing_id);
  if (!listing) return { error: 'listing_not_found' };
  if (listing.status !== 'active') return { error: 'listing_not_available' };
  const start = DateTime.fromISO(a.starts_at, { setZone: true });
  if (!start.isValid)
    return {
      error: 'invalid_start_time',
      note: 'Use the exact starts_at value from get_available_slots.',
    };
  const startsAt = new Date(start.toMillis());
  const endsAt = new Date(startsAt.getTime() + cfg.showing_duration_minutes * 60_000);
  const phone = normalizePhone(a.phone) ?? a.phone;
  const key = bookingKey(ctx.orgId, phone, listing.id, startsAt.toISOString());

  // 1. Idempotency: a retried call returns the original booking.
  const existing = (
    await store.select('showings', {
      where: { organization_id: ctx.orgId, idempotency_key: key },
      limit: 1,
    })
  )[0];
  if (existing && existing.status === 'scheduled') {
    return {
      booked: true,
      already_booked: true,
      showing_id: existing.id,
      when: formatSlotLabel(new Date(existing.starts_at), org.timezone),
      address: listing.address,
    };
  }

  // 2. Re-validate against the live calendar + our own showings (slot may have been taken since it was offered).
  const now = ctx.now?.() ?? new Date();
  let busy;
  try {
    busy = await busyFor(
      ctx,
      new Date(startsAt.getTime() - 86_400_000),
      new Date(endsAt.getTime() + 86_400_000),
    );
  } catch (err) {
    log.error({ err: String(err) }, 'freeBusy failed during booking');
    return {
      booked: false,
      error: 'calendar_unavailable',
      note: 'Could not confirm the calendar. Do not confirm a time; promise a callback.',
    };
  }
  const params = {
    timezone: org.timezone,
    businessHours: org.business_hours,
    durationMinutes: cfg.showing_duration_minutes,
    bufferMinutes: cfg.buffer_minutes,
    minNoticeHours: cfg.min_notice_hours,
    busy,
    now,
  };
  if (!isSlotBookable(params, startsAt)) return conflict(ctx, org, cfg, params, startsAt);

  // 3. Lead
  const lead = await ensureLead(ctx, { phone });
  const leadPatch: Partial<Lead> = {
    name: a.name,
    phone,
    ...(a.email ? { email: a.email } : {}),
    stage: lead.stage === 'new' || lead.stage === 'qualified' ? 'showing_booked' : lead.stage,
  };
  leadPatch.assigned_listing_ids = [...new Set([...(lead.assigned_listing_ids ?? []), listing.id])];
  await store.update('leads', { id: lead.id }, leadPatch);

  // 4. Reserve the row first. The partial unique index (org, starts_at where scheduled) is the final double-booking guard.
  let showing;
  try {
    showing = await store.insert('showings', {
      organization_id: ctx.orgId,
      lead_id: lead.id,
      listing_id: listing.id,
      call_id: ctx.callId,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      status: 'scheduled',
      google_event_id: null,
      idempotency_key: key,
      reminder_sent_at: null,
    });
  } catch (err) {
    if (err instanceof UniqueViolationError) {
      const again = (
        await store.select('showings', {
          where: { organization_id: ctx.orgId, idempotency_key: key },
          limit: 1,
        })
      )[0];
      if (again)
        return {
          booked: true,
          already_booked: true,
          showing_id: again.id,
          when: formatSlotLabel(new Date(again.starts_at), org.timezone),
          address: listing.address,
        };
      return conflict(ctx, org, cfg, params, startsAt);
    }
    throw err;
  }

  // 5. Calendar event. On failure release the reservation so the slot is not lost.
  try {
    const ev = await calendar.createEvent(ctx.orgId, {
      summary: `Showing: ${listing.address} — ${a.name}`,
      description: [
        `Lead: ${a.name}`,
        `Phone: ${phone}`,
        a.email ? `Email: ${a.email}` : '',
        lead.budget_max ? `Budget: up to $${lead.budget_max}` : '',
        lead.timeline ? `Timeline: ${lead.timeline}` : '',
        listing.showing_instructions ? `Instructions: ${listing.showing_instructions}` : '',
        'Booked by your AI receptionist.',
      ]
        .filter(Boolean)
        .join('\n'),
      location: [listing.address, listing.city].filter(Boolean).join(', '),
      start: startsAt,
      end: endsAt,
      timezone: org.timezone,
    });
    showing =
      (await store.update('showings', { id: showing.id }, { google_event_id: ev.id }))[0] ??
      showing;
  } catch (err) {
    log.error({ err: String(err) }, 'calendar createEvent failed; releasing reservation');
    await store.update('showings', { id: showing.id }, { status: 'cancelled' });
    return {
      booked: false,
      error: 'calendar_error',
      note: 'The booking did not go through. Apologise, do not confirm a time, and promise a callback.',
    };
  }

  ctx.state.showingIds.push(showing.id);
  ctx.state.outcome = 'showing_booked';
  const when = formatSlotLabel(startsAt, org.timezone);
  const full = DateTime.fromJSDate(startsAt, { zone: org.timezone }).toFormat(
    "cccc LLL d 'at' h:mm a ZZZZ",
  );
  // 6. Notifications (never fail the booking if SMS/email fail)
  await notifyLead(
    ctx.svc,
    org,
    { phone, name: a.name },
    'showing_confirmation',
    `Hi ${a.name.split(' ')[0]}, you're booked to see ${listing.address} on ${full}. Call this number if you need to change it. — ${org.name}`,
    ctx.callId,
  );
  await notifyAgent(
    ctx.svc,
    org,
    'showing_booked',
    `New showing: ${listing.address}`,
    `${a.name} (${phone}) booked a showing at ${listing.address} on ${full}.`,
    ctx.callId,
  );
  await emit(ctx, 'showing_booked', {
    showing_id: showing.id,
    when,
    address: listing.address,
    name: a.name,
  });
  return {
    booked: true,
    showing_id: showing.id,
    when,
    address: listing.address,
    confirmation_sms_sent_to: phone,
    showing_instructions: listing.showing_instructions,
  };
}

async function conflict(
  ctx: ToolContext,
  org: Organization,
  cfg: AssistantConfig,
  params: Omit<SlotParams, 'rangeStart' | 'rangeEnd'>,
  startsAt: Date,
): Promise<ToolResult> {
  const alt = pickSpreadSlots(
    computeSlots({
      ...params,
      rangeStart: startsAt,
      rangeEnd: new Date(startsAt.getTime() + 7 * 86_400_000),
    }),
    org.timezone,
    3,
  );
  void cfg;
  void ctx;
  return {
    booked: false,
    error: 'slot_unavailable',
    note: 'That time is no longer available. Apologise briefly and offer these alternatives.',
    alternatives: alt,
  };
}

async function logOpenQuestion(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = openQArgs.parse(raw);
  const lead = ctx.state.leadId ?? null;
  const listing = a.listing_id ? await repo.listing(ctx.svc.store, ctx.orgId, a.listing_id) : null;
  await ctx.svc.store.insert('open_questions', {
    organization_id: ctx.orgId,
    call_id: ctx.callId,
    listing_id: listing?.id ?? null,
    lead_id: lead,
    question: a.question,
    resolved: false,
  });
  ctx.state.openQuestions.push(a.question);
  await emit(ctx, 'open_question', { question: a.question, listing: listing?.address ?? null });
  return {
    logged: true,
    instruction:
      'Tell the caller you do not have that detail and that the agent will follow up with the answer.',
  };
}

async function transferToAgent(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const a = transferArgs.parse(raw);
  const { org, cfg } = await loadOrg(ctx);
  const phone = await repo.phone(ctx.svc.store, ctx.orgId);
  const forward = phone?.forward_to_number ?? org.owner_phone;
  const rules = cfg.transfer_rules;
  if (!rules.allow_transfer)
    return {
      transferred: false,
      instruction:
        'Transfers are disabled. Offer to take a detailed message and promise the agent will call back soon.',
    };
  if (
    rules.transfer_during_hours_only &&
    !isWithinBusinessHours(org.business_hours, org.timezone, ctx.now?.() ?? new Date())
  )
    return {
      transferred: false,
      instruction:
        'The agent is outside business hours. Say so kindly, take a message, and promise a callback first thing.',
    };
  if (!forward)
    return {
      transferred: false,
      instruction: 'No transfer number is configured. Take a message instead.',
    };
  if (!ctx.hooks.transfer)
    return {
      transferred: false,
      instruction: 'Transfer is not available on this channel. Take a message instead.',
    };
  try {
    await ctx.hooks.transfer(a.reason, forward);
  } catch (err) {
    ctx.svc.log.error({ err: String(err) }, 'transfer failed');
    return {
      transferred: false,
      instruction: 'The transfer failed. Apologise and take a message.',
    };
  }
  ctx.state.transferred = true;
  ctx.state.outcome = 'transferred';
  await emit(ctx, 'transfer', { reason: a.reason });
  return {
    transferred: true,
    instruction: 'Say a short line like "One moment, connecting you now" and stop talking.',
  };
}

async function endCall(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  const { outcome } = endArgs.parse(raw);
  ctx.state.outcome = ctx.state.outcome === 'showing_booked' ? 'showing_booked' : outcome;
  ctx.state.ended = true;
  await emit(ctx, 'end_call', { outcome: ctx.state.outcome });
  await ctx.hooks.endCall?.(ctx.state.outcome);
  return { ended: true };
}

const HANDLERS: Record<string, (ctx: ToolContext, args: unknown) => Promise<ToolResult>> = {
  search_listings: searchListings,
  get_listing_details: getListingDetails,
  save_lead_info: saveLeadInfo,
  get_available_slots: getAvailableSlots,
  book_showing: bookShowing,
  log_open_question: logOpenQuestion,
  transfer_to_agent: transferToAgent,
  end_call: endCall,
};

/** Validate + run one tool call. Never throws: errors become a structured result the model can speak about. */
export async function executeTool(
  ctx: ToolContext,
  name: string,
  rawArgs: unknown,
): Promise<ToolResult> {
  const handler = HANDLERS[name];
  if (!handler) return { error: 'unknown_tool', name };
  let args: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return { error: 'invalid_arguments', note: 'Arguments were not valid JSON.' };
    }
  }
  try {
    return await handler(ctx, args);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return {
        error: 'invalid_arguments',
        issues: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      };
    }
    ctx.svc.log.error({ tool: name, err: String(err) }, 'tool failed');
    return {
      error: 'tool_failed',
      note: 'Something went wrong on our side. Apologise briefly and offer a callback from the agent.',
    };
  }
}

export { overlaps };
