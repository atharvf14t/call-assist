import { DateTime } from 'luxon';
import type { BusyInterval } from './slots';
import { decryptSecret, encryptSecret } from './security';
import { repo, type DataStore } from './store';
import type { Lead, Organization } from './types';
import { uuid, type Logger, noopLogger } from './util';

// ═════════════════════════════ Calendar
export interface CalendarEventInput {
  summary: string;
  description: string;
  location?: string;
  start: Date;
  end: Date;
  timezone: string;
}

export interface CalendarPort {
  readonly mock: boolean;
  isConnected(orgId: string): Promise<boolean>;
  freeBusy(orgId: string, start: Date, end: Date): Promise<BusyInterval[]>;
  createEvent(orgId: string, ev: CalendarEventInput): Promise<{ id: string }>;
  updateEvent(orgId: string, eventId: string, patch: Partial<CalendarEventInput>): Promise<void>;
  deleteEvent(orgId: string, eventId: string): Promise<void>;
}

interface MockEvent extends CalendarEventInput {
  id: string;
}

/**
 * Mock calendar: in-memory events plus a deterministic "agent already has stuff on" pattern
 * (weekday lunch + two afternoon blocks) so slot offers look realistic in demos.
 */
export class MockCalendar implements CalendarPort {
  readonly mock = true;
  private events = new Map<string, MockEvent[]>();
  constructor(private timezone = 'America/New_York') {}

  async isConnected() {
    return true;
  }

  private base(start: Date, end: Date): BusyInterval[] {
    const out: BusyInterval[] = [];
    let d = DateTime.fromJSDate(start, { zone: this.timezone }).startOf('day');
    const last = DateTime.fromJSDate(end, { zone: this.timezone }).startOf('day');
    while (d <= last) {
      if (d.weekday <= 5) {
        out.push({ start: d.set({ hour: 12 }).toISO()!, end: d.set({ hour: 13 }).toISO()! });
        if (d.weekday === 2 || d.weekday === 4)
          out.push({
            start: d.set({ hour: 15 }).toISO()!,
            end: d.set({ hour: 16, minute: 30 }).toISO()!,
          });
        if (d.weekday === 1)
          out.push({ start: d.set({ hour: 10 }).toISO()!, end: d.set({ hour: 11 }).toISO()! });
      }
      d = d.plus({ days: 1 });
    }
    return out;
  }

  async freeBusy(orgId: string, start: Date, end: Date) {
    const mine = (this.events.get(orgId) ?? []).map((e) => ({
      start: e.start.toISOString(),
      end: e.end.toISOString(),
    }));
    return [...this.base(start, end), ...mine];
  }
  async createEvent(orgId: string, ev: CalendarEventInput) {
    const id = `mock_${uuid().slice(0, 12)}`;
    this.events.set(orgId, [...(this.events.get(orgId) ?? []), { ...ev, id }]);
    return { id };
  }
  async updateEvent(orgId: string, id: string, patch: Partial<CalendarEventInput>) {
    this.events.set(
      orgId,
      (this.events.get(orgId) ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)),
    );
  }
  async deleteEvent(orgId: string, id: string) {
    this.events.set(
      orgId,
      (this.events.get(orgId) ?? []).filter((e) => e.id !== id),
    );
  }
}

export interface GoogleCalendarConfig {
  clientId: string;
  clientSecret: string;
  encryptionKey: string;
}

/** Google Calendar REST client. Refresh tokens are stored AES-256-GCM encrypted. */
export class GoogleCalendar implements CalendarPort {
  readonly mock = false;
  private tokenCache = new Map<string, { token: string; exp: number }>();
  constructor(
    private store: DataStore,
    private cfg: GoogleCalendarConfig,
    private log: Logger = noopLogger,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async isConnected(orgId: string) {
    return Boolean(await repo.calendar(this.store, orgId));
  }

  private async accessToken(orgId: string): Promise<{ token: string; calendarId: string }> {
    const conn = await repo.calendar(this.store, orgId);
    if (!conn) throw new Error('Google Calendar is not connected for this organization');
    const cached = this.tokenCache.get(orgId);
    if (cached && cached.exp > Date.now() + 30_000)
      return { token: cached.token, calendarId: conn.calendar_id };
    const refresh = decryptSecret(conn.encrypted_refresh_token, this.cfg.encryptionKey);
    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        refresh_token: refresh,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      // invalid_grant = the agent revoked access or the token expired: the dashboard should ask them to reconnect.
      if (/invalid_grant/.test(text)) {
        this.log.error(
          { orgId },
          'Google refresh token revoked or expired; the agent must reconnect their calendar',
        );
        await this.promptReconnect(orgId);
      }
      throw new Error(`Google token refresh failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.tokenCache.set(orgId, {
      token: json.access_token,
      exp: Date.now() + json.expires_in * 1000,
    });
    return { token: json.access_token, calendarId: conn.calendar_id };
  }

  /** One in-app notice per day telling the agent their calendar needs reconnecting (shown in the dashboard bell). */
  private async promptReconnect(orgId: string): Promise<void> {
    try {
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const recent = await this.store.select('notifications', {
        where: { organization_id: orgId, kind: 'calendar_disconnected' },
        gte: { created_at: since },
        limit: 1,
      });
      if (recent.length) return;
      await this.store.insert('notifications', {
        organization_id: orgId,
        kind: 'calendar_disconnected',
        channel: 'in_app',
        recipient: null,
        subject: 'Reconnect your Google Calendar',
        body: 'Google rejected the saved calendar access, so the assistant cannot offer or book showings. Open Settings → Calendar and reconnect.',
        status: 'sent',
        related_call_id: null,
        read_at: null,
      });
    } catch (err) {
      this.log.error({ err: String(err), orgId }, 'could not record calendar reconnect notice');
    }
  }

  private async call<T>(
    orgId: string,
    path: (calendarId: string) => string,
    init: RequestInit = {},
  ): Promise<T> {
    const send = async () => {
      const { token, calendarId } = await this.accessToken(orgId);
      return this.fetchImpl(
        `https://www.googleapis.com/calendar/v3${path(encodeURIComponent(calendarId))}`,
        {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...(init.headers ?? {}),
          },
          signal: AbortSignal.timeout(10_000),
        },
      );
    };
    let res = await send();
    if (res.status === 401) {
      // A cached access token can be revoked early: drop it and retry once with a fresh one.
      this.tokenCache.delete(orgId);
      res = await send();
    }
    if (!res.ok && res.status !== 404 && res.status !== 410) {
      throw new Error(`Google Calendar ${res.status}: ${await res.text()}`);
    }
    if (res.status === 204 || res.status === 404 || res.status === 410) return undefined as T;
    return (await res.json()) as T;
  }

  async freeBusy(orgId: string, start: Date, end: Date) {
    const { calendarId } = await this.accessToken(orgId);
    const data = await this.call<{
      calendars: Record<string, { busy: { start: string; end: string }[] }>;
    }>(orgId, () => '/freeBusy', {
      method: 'POST',
      body: JSON.stringify({
        timeMin: start.toISOString(),
        timeMax: end.toISOString(),
        items: [{ id: calendarId }],
      }),
    });
    return data?.calendars?.[calendarId]?.busy ?? [];
  }

  async createEvent(orgId: string, ev: CalendarEventInput) {
    const created = await this.call<{ id: string }>(orgId, (cal) => `/calendars/${cal}/events`, {
      method: 'POST',
      body: JSON.stringify({
        summary: ev.summary,
        description: ev.description,
        location: ev.location,
        start: { dateTime: ev.start.toISOString(), timeZone: ev.timezone },
        end: { dateTime: ev.end.toISOString(), timeZone: ev.timezone },
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] },
      }),
    });
    return { id: created.id };
  }

  async updateEvent(orgId: string, eventId: string, patch: Partial<CalendarEventInput>) {
    const body: Record<string, unknown> = {};
    if (patch.summary) body.summary = patch.summary;
    if (patch.description) body.description = patch.description;
    if (patch.start) body.start = { dateTime: patch.start.toISOString(), timeZone: patch.timezone };
    if (patch.end) body.end = { dateTime: patch.end.toISOString(), timeZone: patch.timezone };
    await this.call(orgId, (cal) => `/calendars/${cal}/events/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async deleteEvent(orgId: string, eventId: string) {
    await this.call(orgId, (cal) => `/calendars/${cal}/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
    });
  }
}

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'openid',
  'email',
];

export function googleAuthUrl(cfg: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state: cfg.state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export async function exchangeGoogleCode(
  cfg: { clientId: string; clientSecret: string; redirectUri: string; encryptionKey: string },
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ encryptedRefreshToken: string; email: string | null }> {
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) throw new Error(`Google code exchange failed (${res.status}): ${await res.text()}`);
  const json = (await res.json()) as { refresh_token?: string; id_token?: string };
  if (!json.refresh_token)
    throw new Error('Google did not return a refresh token. Revoke access and reconnect.');
  let email: string | null = null;
  if (json.id_token) {
    try {
      email =
        (
          JSON.parse(Buffer.from(json.id_token.split('.')[1]!, 'base64url').toString()) as {
            email?: string;
          }
        ).email ?? null;
    } catch {
      email = null;
    }
  }
  return { encryptedRefreshToken: encryptSecret(json.refresh_token, cfg.encryptionKey), email };
}

// ═════════════════════════════ SMS + Email
export interface SmsPort {
  readonly mock: boolean;
  send(to: string, body: string, from?: string | null): Promise<{ sid: string }>;
}
export interface EmailPort {
  readonly mock: boolean;
  send(to: string, subject: string, text: string): Promise<{ id: string }>;
}

export class MockSms implements SmsPort {
  readonly mock = true;
  readonly sent: { to: string; body: string }[] = [];
  constructor(private log: Logger = noopLogger) {}
  async send(to: string, body: string) {
    this.sent.push({ to, body });
    this.log.info({ to, body }, 'mock sms');
    return { sid: `SMmock${uuid().slice(0, 8)}` };
  }
}
export class MockEmail implements EmailPort {
  readonly mock = true;
  readonly sent: { to: string; subject: string; text: string }[] = [];
  constructor(private log: Logger = noopLogger) {}
  async send(to: string, subject: string, text: string) {
    this.sent.push({ to, subject, text });
    this.log.info({ to, subject }, 'mock email');
    return { id: `mock_${uuid().slice(0, 8)}` };
  }
}

export class TwilioSms implements SmsPort {
  readonly mock = false;
  constructor(
    private sid: string,
    private token: string,
    private defaultFrom: string | undefined,
  ) {}
  async send(to: string, body: string, from?: string | null) {
    const sender = from ?? this.defaultFrom;
    if (!sender)
      throw new Error(
        'No SMS sender number configured (TWILIO_SMS_FROM or the organization number)',
      );
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${this.sid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${this.sid}:${this.token}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: to, From: sender, Body: body }),
      },
    );
    if (!res.ok) throw new Error(`Twilio SMS ${res.status}: ${await res.text()}`);
    return { sid: ((await res.json()) as { sid: string }).sid };
  }
}

export class ResendEmail implements EmailPort {
  readonly mock = false;
  constructor(
    private apiKey: string,
    private from: string,
  ) {}
  async send(to: string, subject: string, text: string) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text }),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
    return { id: ((await res.json()) as { id: string }).id };
  }
}

// ═════════════════════════════ Notifier (domain-level; persists a notification row for each send)
export interface Services {
  store: DataStore;
  calendar: CalendarPort;
  sms: SmsPort;
  email: EmailPort;
  log: Logger;
  /** The organization's Twilio number is used as SMS sender when available. */
  smsFromFor?: (orgId: string) => Promise<string | null>;
}

async function safely<T>(log: Logger, what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    log.error({ err: String(err) }, `${what} failed`);
    return null;
  }
}

export async function notifyAgent(
  svc: Services,
  org: Organization,
  kind: string,
  subject: string,
  body: string,
  callId?: string | null,
): Promise<void> {
  const from = (await svc.smsFromFor?.(org.id)) ?? null;
  await svc.store.insert('notifications', {
    organization_id: org.id,
    kind,
    channel: 'in_app',
    subject,
    body,
    recipient: null,
    status: 'sent',
    related_call_id: callId ?? null,
    read_at: null,
  });
  if (org.owner_phone) {
    const ok = await safely(svc.log, 'agent sms', () =>
      svc.sms.send(org.owner_phone!, `${subject}\n${body}`.slice(0, 600), from),
    );
    await svc.store.insert('notifications', {
      organization_id: org.id,
      kind,
      channel: 'sms',
      recipient: org.owner_phone,
      subject,
      body,
      status: ok ? 'sent' : 'failed',
      related_call_id: callId ?? null,
      read_at: null,
    });
  }
  if (org.owner_email) {
    const ok = await safely(svc.log, 'agent email', () =>
      svc.email.send(org.owner_email!, subject, body),
    );
    await svc.store.insert('notifications', {
      organization_id: org.id,
      kind,
      channel: 'email',
      recipient: org.owner_email,
      subject,
      body,
      status: ok ? 'sent' : 'failed',
      related_call_id: callId ?? null,
      read_at: null,
    });
  }
}

export async function notifyLead(
  svc: Services,
  org: Organization,
  lead: Pick<Lead, 'phone' | 'name'>,
  kind: string,
  body: string,
  callId?: string | null,
): Promise<void> {
  if (!lead.phone) return;
  const from = (await svc.smsFromFor?.(org.id)) ?? null;
  const ok = await safely(svc.log, 'lead sms', () => svc.sms.send(lead.phone!, body, from));
  await svc.store.insert('notifications', {
    organization_id: org.id,
    kind,
    channel: 'sms',
    recipient: lead.phone,
    subject: null,
    body,
    status: ok ? 'sent' : 'failed',
    related_call_id: callId ?? null,
    read_at: null,
  });
}
