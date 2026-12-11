import { DateTime } from 'luxon';
import { MockEmbedder, OpenAIEmbedder, type Embedder } from './embeddings';
import { capabilities, type Capabilities, type SharedEnv } from './env';
import {
  GoogleCalendar,
  MockCalendar,
  MockEmail,
  MockSms,
  ResendEmail,
  TwilioSms,
  notifyLead,
  type CalendarPort,
  type EmailPort,
  type Services,
  type SmsPort,
} from './integrations';
import { MockLlm, OpenAILlm, type LlmClient } from './llm';
import { computeSlots, formatSlotLabel, isSlotBookable } from './slots';
import { repo, UniqueViolationError, type DataStore } from './store';
import type { PostCallDeps } from './postcall';
import { ratesFromEnv } from './usage';
import { createLogger, type Logger } from './util';

export interface AppServices {
  svc: Services;
  llm: LlmClient;
  embedder: Embedder;
  caps: Capabilities;
  env: SharedEnv;
  postCallDeps: PostCallDeps;
}

interface MockSingletons {
  calendar: MockCalendar;
  sms: MockSms;
  email: MockEmail;
}
const G = globalThis as unknown as { __estateMocks?: MockSingletons };

/** Wire every port: real adapters when credentials exist, in-memory mocks otherwise. */
export function buildServices(
  env: SharedEnv,
  store: DataStore,
  log: Logger = createLogger(),
): AppServices {
  const caps = capabilities(env);
  G.__estateMocks ??= {
    calendar: new MockCalendar(),
    sms: new MockSms(log),
    email: new MockEmail(log),
  };
  const mocks = G.__estateMocks;

  const calendar: CalendarPort =
    caps.google && store.kind === 'supabase'
      ? new GoogleCalendar(
          store,
          {
            clientId: env.GOOGLE_CLIENT_ID!,
            clientSecret: env.GOOGLE_CLIENT_SECRET!,
            encryptionKey: env.ENCRYPTION_KEY!,
          },
          log,
        )
      : mocks.calendar;
  const sms: SmsPort = caps.twilio
    ? new TwilioSms(env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!, env.TWILIO_SMS_FROM)
    : mocks.sms;
  const email: EmailPort = caps.resend
    ? new ResendEmail(env.RESEND_API_KEY!, env.EMAIL_FROM)
    : mocks.email;
  const llm: LlmClient = caps.openai ? new OpenAILlm(env.OPENAI_API_KEY!) : new MockLlm();
  const embedder: Embedder = caps.openai
    ? new OpenAIEmbedder(env.OPENAI_API_KEY!, env.EMBEDDING_MODEL)
    : new MockEmbedder();

  const svc: Services = {
    store,
    calendar,
    sms,
    email,
    log,
    smsFromFor: async (orgId) =>
      (await repo.phone(store, orgId))?.e164 ?? env.TWILIO_SMS_FROM ?? null,
  };
  const postCallDeps: PostCallDeps = {
    svc,
    llm,
    summaryModel: env.SUMMARY_MODEL,
    rates: ratesFromEnv(env),
    maxDailySpendUsd: env.MAX_DAILY_SPEND_USD,
    agencyAdmin: { email: env.AGENCY_ADMIN_EMAIL, phone: env.AGENCY_ADMIN_PHONE },
  };
  return { svc, llm, embedder, caps, env, postCallDeps };
}

// ═════════════════════════════ Showing management (reschedule / cancel) — shared by the dashboard and any future channel
export async function cancelShowing(
  svc: Services,
  orgId: string,
  showingId: string,
  opts: { notify?: boolean } = {},
): Promise<{ ok: boolean; error?: string }> {
  const showing = await repo.showing(svc.store, orgId, showingId);
  if (!showing) return { ok: false, error: 'not_found' };
  if (showing.status !== 'scheduled') return { ok: false, error: 'not_scheduled' };
  const [org, listing, lead] = await Promise.all([
    repo.org(svc.store, orgId),
    showing.listing_id ? repo.listing(svc.store, orgId, showing.listing_id) : null,
    showing.lead_id ? repo.lead(svc.store, orgId, showing.lead_id) : null,
  ]);
  if (showing.google_event_id)
    await svc.calendar
      .deleteEvent(orgId, showing.google_event_id)
      .catch((e) => svc.log.error({ err: String(e) }, 'calendar delete failed'));
  await svc.store.update('showings', { id: showing.id }, { status: 'cancelled' });
  if (lead && org && opts.notify !== false) {
    const when = DateTime.fromISO(showing.starts_at, { zone: org.timezone }).toFormat(
      "cccc LLL d 'at' h:mm a",
    );
    await notifyLead(
      svc,
      org,
      lead,
      'showing_cancelled',
      `Your showing${listing ? ` at ${listing.address}` : ''} on ${when} has been cancelled. Reply here if you'd like to rebook. — ${org.name}`,
    );
  }
  return { ok: true };
}

export async function rescheduleShowing(
  svc: Services,
  orgId: string,
  showingId: string,
  newStartIso: string,
): Promise<{ ok: boolean; error?: string }> {
  const showing = await repo.showing(svc.store, orgId, showingId);
  if (!showing) return { ok: false, error: 'not_found' };
  if (showing.status !== 'scheduled') return { ok: false, error: 'not_scheduled' };
  const [org, cfg, listing, lead] = await Promise.all([
    repo.org(svc.store, orgId),
    repo.config(svc.store, orgId),
    showing.listing_id ? repo.listing(svc.store, orgId, showing.listing_id) : null,
    showing.lead_id ? repo.lead(svc.store, orgId, showing.lead_id) : null,
  ]);
  if (!org || !cfg) return { ok: false, error: 'not_found' };
  const start = new Date(newStartIso);
  if (Number.isNaN(start.getTime())) return { ok: false, error: 'invalid_time' };
  const end = new Date(start.getTime() + cfg.showing_duration_minutes * 60_000);
  const [calBusy, others] = await Promise.all([
    svc.calendar.freeBusy(
      orgId,
      new Date(start.getTime() - 86_400_000),
      new Date(end.getTime() + 86_400_000),
    ),
    svc.store.select('showings', { where: { organization_id: orgId, status: 'scheduled' } }),
  ]);
  const busy = [
    ...calBusy.filter(
      (b) =>
        !(showing.google_event_id && b.start === showing.starts_at && b.end === showing.ends_at),
    ),
    ...others
      .filter((s) => s.id !== showing.id)
      .map((s) => ({ start: s.starts_at, end: s.ends_at })),
  ];
  const ok = isSlotBookable(
    {
      timezone: org.timezone,
      businessHours: org.business_hours,
      durationMinutes: cfg.showing_duration_minutes,
      bufferMinutes: cfg.buffer_minutes,
      minNoticeHours: 0,
      busy,
    },
    start,
  );
  if (!ok) return { ok: false, error: 'slot_unavailable' };
  try {
    await svc.store.update(
      'showings',
      { id: showing.id },
      { starts_at: start.toISOString(), ends_at: end.toISOString() },
    );
  } catch (err) {
    if (err instanceof UniqueViolationError) return { ok: false, error: 'slot_unavailable' };
    throw err;
  }
  if (showing.google_event_id)
    await svc.calendar
      .updateEvent(orgId, showing.google_event_id, { start, end, timezone: org.timezone })
      .catch((e) => svc.log.error({ err: String(e) }, 'calendar update failed'));
  if (lead)
    await notifyLead(
      svc,
      org,
      lead,
      'showing_rescheduled',
      `Your showing${listing ? ` at ${listing.address}` : ''} has moved to ${formatSlotLabel(start, org.timezone)}. See you then! — ${org.name}`,
    );
  return { ok: true };
}

/** Available slots for the reschedule picker in the dashboard. */
export async function suggestSlots(svc: Services, orgId: string, days = 10) {
  const [org, cfg] = await Promise.all([repo.org(svc.store, orgId), repo.config(svc.store, orgId)]);
  if (!org || !cfg) return [];
  const start = new Date();
  const end = new Date(Date.now() + days * 86_400_000);
  const [calBusy, showings] = await Promise.all([
    svc.calendar.freeBusy(orgId, start, end),
    svc.store.select('showings', { where: { organization_id: orgId, status: 'scheduled' } }),
  ]);
  return computeSlots({
    timezone: org.timezone,
    businessHours: org.business_hours,
    rangeStart: start,
    rangeEnd: end,
    durationMinutes: cfg.showing_duration_minutes,
    bufferMinutes: cfg.buffer_minutes,
    minNoticeHours: cfg.min_notice_hours,
    busy: [...calBusy, ...showings.map((s) => ({ start: s.starts_at, end: s.ends_at }))],
  });
}
