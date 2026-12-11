import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../security';
import { exchangeGoogleCode, GoogleCalendar, googleAuthUrl, GOOGLE_SCOPES } from '../integrations';
import { sendDueReminders } from '../reminders';
import { repo } from '../store';
import { noopLogger } from '../util';
import { makeApp } from './helpers';

const KEY = 'ab'.repeat(32); // 64 hex chars = 32 bytes
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

async function googleSetup(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const { app, store, orgId } = await makeApp();
  await store.insert('calendar_connections', {
    organization_id: orgId,
    provider: 'google',
    account_email: 'a@b.c',
    calendar_id: 'primary',
    encrypted_refresh_token: encryptSecret('refresh-123', KEY),
  });
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  const cal = new GoogleCalendar(
    store,
    { clientId: 'cid', clientSecret: 'sec', encryptionKey: KEY },
    noopLogger,
    fetchImpl,
  );
  return { cal, calls, orgId, app, store };
}

describe('GoogleCalendar', () => {
  it('refreshes the token once, caches it, and posts a freeBusy query for the connected calendar', async () => {
    const { cal, calls, orgId } = await googleSetup((url) =>
      url.includes('oauth2')
        ? json({ access_token: 'at-1', expires_in: 3600 })
        : json({
            calendars: {
              primary: { busy: [{ start: '2026-12-11T15:00:00Z', end: '2026-12-11T16:00:00Z' }] },
            },
          }),
    );
    const a = new Date('2026-12-11T00:00:00Z');
    const b = new Date('2026-12-12T00:00:00Z');
    expect(await cal.freeBusy(orgId, a, b)).toHaveLength(1);
    await cal.freeBusy(orgId, a, b);
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const refreshBody = new URLSearchParams(calls[0]!.init.body as URLSearchParams);
    expect(refreshBody.get('refresh_token')).toBe('refresh-123'); // decrypted before sending
    expect(refreshBody.get('grant_type')).toBe('refresh_token');
    const fb = calls.find((c) => c.url.endsWith('/freeBusy'))!;
    expect((fb.init.headers as Record<string, string>).Authorization).toBe('Bearer at-1');
    expect(JSON.parse(fb.init.body as string)).toMatchObject({ items: [{ id: 'primary' }] });
  });

  it('creates, updates and deletes events; a 404 on delete is treated as already gone', async () => {
    const { cal, calls, orgId } = await googleSetup((url, init) => {
      if (url.includes('oauth2')) return json({ access_token: 't', expires_in: 3600 });
      if (init.method === 'DELETE') return new Response('', { status: 404 });
      if (init.method === 'PATCH') return json({});
      return json({ id: 'evt_9' });
    });
    const ev = await cal.createEvent(orgId, {
      summary: 'Showing',
      description: 'd',
      location: 'x',
      start: new Date('2026-12-11T15:00:00Z'),
      end: new Date('2026-12-11T15:30:00Z'),
      timezone: 'America/Chicago',
    });
    expect(ev.id).toBe('evt_9');
    const created = JSON.parse(
      calls.find((c) => c.init.method === 'POST' && c.url.includes('/events'))!.init.body as string,
    );
    expect(created).toMatchObject({
      summary: 'Showing',
      start: { dateTime: '2026-12-11T15:00:00.000Z', timeZone: 'America/Chicago' },
    });
    await cal.updateEvent(orgId, 'evt_9', {
      start: new Date('2026-12-11T16:00:00Z'),
      end: new Date('2026-12-11T16:30:00Z'),
      timezone: 'America/Chicago',
    });
    await expect(cal.deleteEvent(orgId, 'evt_9')).resolves.toBeUndefined();
  });

  it('retries once with a fresh token when Google answers 401', async () => {
    let n = 0;
    const { cal, calls, orgId } = await googleSetup((url) => {
      if (url.includes('oauth2')) return json({ access_token: `at-${++n}`, expires_in: 3600 });
      return calls.filter((c) => c.url.endsWith('/freeBusy')).length === 1
        ? new Response('expired', { status: 401 })
        : json({ calendars: { primary: { busy: [] } } });
    });
    expect(await cal.freeBusy(orgId, new Date(), new Date(Date.now() + 1000))).toEqual([]);
    const auths = calls
      .filter((c) => c.url.endsWith('/freeBusy'))
      .map((c) => (c.init.headers as Record<string, string>).Authorization);
    expect(auths).toEqual(['Bearer at-1', 'Bearer at-2']);
  });

  it('surfaces a revoked refresh token as an error (so booking releases the slot)', async () => {
    const { cal, orgId, store } = await googleSetup(() => json({ error: 'invalid_grant' }, 400));
    await expect(cal.freeBusy(orgId, new Date(), new Date())).rejects.toThrow(
      /token refresh failed \(400\)/,
    );
    await expect(cal.freeBusy(orgId, new Date(), new Date())).rejects.toThrow();
    // the agent gets exactly one "reconnect" notice per day, however many calls fail
    expect(
      await store.select('notifications', {
        where: { organization_id: orgId, kind: 'calendar_disconnected' },
      }),
    ).toHaveLength(1);
  });

  it('raises a clear error for an organization that never connected', async () => {
    const { cal } = await googleSetup(() => json({}));
    await expect(
      cal.freeBusy('00000000-0000-4000-8000-0000000000ff', new Date(), new Date()),
    ).rejects.toThrow(/not connected/);
  });
});

describe('Google OAuth helpers', () => {
  it('builds an offline, consent-forced auth URL with minimal calendar scopes and state', () => {
    const u = new URL(
      googleAuthUrl({
        clientId: 'cid',
        redirectUri: 'https://app.test/api/google/callback',
        state: 'nonce.1',
      }),
    );
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('state')).toBe('nonce.1');
    expect(u.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
    expect(GOOGLE_SCOPES.join(' ')).not.toMatch(/auth\/calendar(\s|$)/); // not full calendar access
  });

  it('exchanges the code and returns an encrypted refresh token plus the account email', async () => {
    const idToken =
      'x.' +
      Buffer.from(JSON.stringify({ email: 'agent@example.com' })).toString('base64url') +
      '.y';
    const res = await exchangeGoogleCode(
      { clientId: 'c', clientSecret: 's', redirectUri: 'r', encryptionKey: KEY },
      'code-1',
      (async () => json({ refresh_token: 'rt-abc', id_token: idToken })) as unknown as typeof fetch,
    );
    expect(res.email).toBe('agent@example.com');
    expect(res.encryptedRefreshToken).not.toContain('rt-abc');
    expect(decryptSecret(res.encryptedRefreshToken, KEY)).toBe('rt-abc');
  });

  it('fails clearly when Google returns no refresh token', async () => {
    await expect(
      exchangeGoogleCode(
        { clientId: 'c', clientSecret: 's', redirectUri: 'r', encryptionKey: KEY },
        'x',
        (async () => json({ access_token: 'only' })) as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/refresh token/);
  });
});

describe('showing reminders', () => {
  async function withShowing(startsInHours: number) {
    const { app, store, orgId } = await makeApp();
    await store.remove('showings', { organization_id: orgId }); // seed data has its own showings
    const lead = await store.insert('leads', {
      organization_id: orgId,
      name: 'Dana Fox',
      phone: '+13125550111',
      stage: 'showing_booked',
    });
    const listing = (
      await store.select('listings', {
        where: { organization_id: orgId, status: 'active' },
        limit: 1,
      })
    )[0]!;
    const starts = new Date(Date.now() + startsInHours * 3_600_000);
    const sh = await store.insert('showings', {
      organization_id: orgId,
      lead_id: lead.id,
      listing_id: listing.id,
      call_id: null,
      starts_at: starts.toISOString(),
      ends_at: new Date(starts.getTime() + 1_800_000).toISOString(),
      status: 'scheduled',
      google_event_id: null,
      idempotency_key: `k${startsInHours}`,
      reminder_sent_at: null,
    });
    return { app, store, sh, listing };
  }

  it('texts the lead once for a showing inside the reminder window', async () => {
    const { app, store, sh, listing } = await withShowing(20);
    expect(await sendDueReminders(app.svc)).toBe(1);
    expect(await sendDueReminders(app.svc)).toBe(0); // idempotent
    const sms = (await store.select('notifications', { where: { kind: 'showing_reminder' } }))[0]!;
    expect(sms).toMatchObject({ channel: 'sms', recipient: '+13125550111', status: 'sent' });
    expect(sms.body).toContain(listing.address);
    expect(
      (await store.select('showings', { where: { id: sh.id } }))[0]!.reminder_sent_at,
    ).toBeTruthy();
  });

  it('skips showings that are too far out, already past, or cancelled', async () => {
    const far = await withShowing(60);
    expect(await sendDueReminders(far.app.svc)).toBe(0);
    const past = await withShowing(-2);
    expect(await sendDueReminders(past.app.svc)).toBe(0);
    const cancelled = await withShowing(5);
    await cancelled.store.update('showings', { id: cancelled.sh.id }, { status: 'cancelled' });
    expect(await sendDueReminders(cancelled.app.svc)).toBe(0);
  });

  it('releases the claim when sending throws, so a later sweep retries', async () => {
    const { app, store, sh } = await withShowing(10);
    // notifyLead swallows SMS errors (recorded as failed), so force a hard failure via the store lookup instead
    const broken = {
      ...app.svc,
      store: new Proxy(store, {
        get: (t, k) =>
          k === 'select'
            ? async (tbl: string, q: any) =>
                tbl === 'organizations' ? Promise.reject(new Error('db')) : t.select(tbl as any, q)
            : (t as any)[k],
      }),
    } as unknown as typeof app.svc;
    expect(await sendDueReminders(broken)).toBe(0);
    expect(
      (await store.select('showings', { where: { id: sh.id } }))[0]!.reminder_sent_at,
    ).toBeNull();
    expect(await sendDueReminders(app.svc)).toBe(1);
  });

  it('records a failed notification (not a crash) when the SMS provider errors', async () => {
    const { app, store } = await withShowing(8);
    const svc = {
      ...app.svc,
      sms: { mock: true, send: async () => Promise.reject(new Error('down')) },
    } as unknown as typeof app.svc;
    expect(await sendDueReminders(svc)).toBe(1);
    expect(
      (await store.select('notifications', { where: { kind: 'showing_reminder' } }))[0]!.status,
    ).toBe('failed');
    void repo;
  });
});
