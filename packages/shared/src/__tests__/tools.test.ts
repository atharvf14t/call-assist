import { beforeEach, describe, expect, it } from 'vitest';
import { executeTool, bookingKey } from '../tools';
import { makeApp, makeCtx } from './helpers';

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let ctxBundle: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => {
  ctxBundle = await makeApp();
});

async function firstActiveSale() {
  const { store, orgId } = ctxBundle;
  return (
    await store.select('listings', {
      where: { organization_id: orgId, status: 'active', listing_type: 'sale' },
    })
  )[0]!;
}

describe('search_listings', () => {
  it('returns at most 3 active listings, honours filters, and includes spoken price + address', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const r = (await executeTool(ctx, 'search_listings', {
      query: 'house with a pool near the park',
      listing_type: 'sale',
      max_price: 2_000_000,
    })) as R;
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.length).toBeLessThanOrEqual(3);
    for (const x of r.results) {
      expect(x.price).toBeLessThanOrEqual(2_000_000);
      expect(x.status).toBe('active');
      expect(x.price_spoken).toMatch(/dollars/);
    }
  });
  it('never returns sold or pending listings', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const r = (await executeTool(ctx, 'search_listings', {
      query: 'Tarrytown wine cellar estate',
    })) as R;
    expect(r.results.map((x: R) => x.address)).not.toContain('2204 Windsor Road');
  });
  it('speaks prices and addresses like a person', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const r = (await executeTool(ctx, 'search_listings', { neighborhood: 'Hyde Park' })) as R;
    expect(r.results[0].address_spoken).toBe('forty-two Maple Street');
    expect(r.results[0].price_spoken).toBe('one point two five million dollars');
  });
  it('rejects invalid arguments without throwing', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const r = (await executeTool(ctx, 'search_listings', { min_price: 'lots' })) as R;
    expect(r.error).toBe('invalid_arguments');
  });
});

describe('get_listing_details', () => {
  it('flags unknown fields instead of inventing them', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const { store, orgId } = ctxBundle;
    const maple = (
      await store.select('listings', {
        where: { organization_id: orgId, address: '42 Maple Street' },
      })
    )[0]!;
    const r = (await executeTool(ctx, 'get_listing_details', { listing_id: maple.id })) as R;
    expect(r.unknown_fields).toContain('hoa_fees');
    expect(r.hoa_fees_monthly).toBeNull();
    expect(r.pet_policy).toBeNull();
  });
  it('does not leak listings from another organization', async () => {
    const ctx = makeCtx(ctxBundle.app, '99999999-0000-4000-8000-000000000000');
    const l = await firstActiveSale();
    const r = (await executeTool(ctx, 'get_listing_details', { listing_id: l.id })) as R;
    expect(r.error).toBe('listing_not_found');
  });
});

describe('save_lead_info', () => {
  it('creates a lead from the caller id, merges incrementally and moves the stage to qualified', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550777');
    await executeTool(ctx, 'save_lead_info', { name: 'Sam Rivera', intent: 'buy' });
    await executeTool(ctx, 'save_lead_info', { budget_max: 900000, preferred_areas: ['Mueller'] });
    await executeTool(ctx, 'save_lead_info', {
      preferred_areas: ['Zilker'],
      timeline: 'within 2 months',
    });
    const leads = await ctxBundle.store.select('leads', { where: { phone: '+15125550777' } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      name: 'Sam Rivera',
      intent: 'buy',
      budget_max: 900000,
      stage: 'qualified',
    });
    expect(leads[0]!.preferred_areas).toEqual(['Mueller', 'Zilker']);
  });
  it('emits a lead_update event with only the changed fields', async () => {
    const events: { type: string; payload: R }[] = [];
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550778');
    ctx.hooks.event = (type, payload) => void events.push({ type, payload });
    await executeTool(ctx, 'save_lead_info', { name: 'Alex' });
    await executeTool(ctx, 'save_lead_info', { name: 'Alex' }); // no-op
    expect(events.filter((e) => e.type === 'lead_update')).toHaveLength(1);
  });
});

describe('availability + booking', () => {
  async function offered() {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550888');
    const l = await firstActiveSale();
    const r = (await executeTool(ctx, 'get_available_slots', { listing_id: l.id })) as R;
    return { ctx, l, slots: r.slots as { starts_at: string; label: string }[] };
  }

  it('offers up to 3 real slots', async () => {
    const { slots } = await offered();
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.length).toBeLessThanOrEqual(3);
  });

  it('books a showing: writes the row, creates the calendar event, texts the lead and alerts the agent', async () => {
    const { ctx, l, slots } = await offered();
    const r = (await executeTool(ctx, 'book_showing', {
      listing_id: l.id,
      starts_at: slots[0]!.starts_at,
      name: 'Jamie Cole',
      phone: '+15125550888',
    })) as R;
    expect(r.booked).toBe(true);
    const rows = await ctxBundle.store.select('showings', { where: { id: r.showing_id } });
    expect(rows[0]).toMatchObject({ status: 'scheduled', listing_id: l.id });
    expect(rows[0]!.google_event_id).toMatch(/^mock_/);
    const sms = (ctxBundle.app.svc.sms as unknown as { sent: { to: string; body: string }[] }).sent;
    expect(sms.some((m) => m.to === '+15125550888' && m.body.includes(l.address))).toBe(true);
    expect(sms.some((m) => m.to === '+15125550142')).toBe(true); // agent alert
    const lead = (await ctxBundle.store.select('leads', { where: { phone: '+15125550888' } }))[0]!;
    expect(lead.stage).toBe('showing_booked');
    expect(ctx.state.outcome).toBe('showing_booked');
  });

  it('is idempotent: retrying the same booking returns the original and sends nothing twice', async () => {
    const { ctx, l, slots } = await offered();
    const args = {
      listing_id: l.id,
      starts_at: slots[0]!.starts_at,
      name: 'Jamie Cole',
      phone: '+15125550888',
    };
    const a = (await executeTool(ctx, 'book_showing', args)) as R;
    const smsBefore = (ctxBundle.app.svc.sms as unknown as { sent: unknown[] }).sent.length;
    const b = (await executeTool(ctx, 'book_showing', args)) as R;
    expect(b.already_booked).toBe(true);
    expect(b.showing_id).toBe(a.showing_id);
    expect((ctxBundle.app.svc.sms as unknown as { sent: unknown[] }).sent.length).toBe(smsBefore);
    const rows = await ctxBundle.store.select('showings', {
      where: {
        idempotency_key: bookingKey(
          ctxBundle.orgId,
          '+15125550888',
          l.id,
          new Date(slots[0]!.starts_at).toISOString(),
        ),
      },
    });
    expect(rows).toHaveLength(1);
  });

  it('prevents double booking: two callers racing for the same slot, exactly one wins', async () => {
    const { l, slots } = await offered();
    const a = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550001');
    const b = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550002');
    const [ra, rb] = (await Promise.all([
      executeTool(a, 'book_showing', {
        listing_id: l.id,
        starts_at: slots[0]!.starts_at,
        name: 'Caller A',
        phone: '+15125550001',
      }),
      executeTool(b, 'book_showing', {
        listing_id: l.id,
        starts_at: slots[0]!.starts_at,
        name: 'Caller B',
        phone: '+15125550002',
      }),
    ])) as R[];
    expect([ra!.booked, rb!.booked].filter(Boolean)).toHaveLength(1);
    const loser = ra!.booked ? rb! : ra!;
    expect(loser.error).toBe('slot_unavailable');
    expect(loser.alternatives.length).toBeGreaterThan(0);
    const scheduled = await ctxBundle.store.select('showings', {
      where: { starts_at: new Date(slots[0]!.starts_at).toISOString(), status: 'scheduled' },
    });
    expect(scheduled).toHaveLength(1);
  });

  it('refuses a slot that overlaps an existing showing (buffer applies), and one outside business hours', async () => {
    const { ctx, l, slots } = await offered();
    await executeTool(ctx, 'book_showing', {
      listing_id: l.id,
      starts_at: slots[0]!.starts_at,
      name: 'First',
      phone: '+15125550888',
    });
    const overlapStart = new Date(
      new Date(slots[0]!.starts_at).getTime() + 30 * 60_000,
    ).toISOString(); // within 15 min buffer
    const other = makeCtx(ctxBundle.app, ctxBundle.orgId, '+15125550003');
    const r = (await executeTool(other, 'book_showing', {
      listing_id: l.id,
      starts_at: overlapStart,
      name: 'Second',
      phone: '+15125550003',
    })) as R;
    expect(r.booked).toBe(false);
    const night = new Date(Date.now() + 3 * 86_400_000);
    night.setUTCHours(6, 0, 0, 0);
    const r2 = (await executeTool(other, 'book_showing', {
      listing_id: l.id,
      starts_at: night.toISOString(),
      name: 'Third',
      phone: '+15125550003',
    })) as R;
    expect(r2.booked).toBe(false);
  });

  it('does not book pending/sold listings', async () => {
    const { store, orgId } = ctxBundle;
    const sold = (
      await store.select('listings', { where: { organization_id: orgId, status: 'sold' } })
    )[0]!;
    const ctx = makeCtx(ctxBundle.app, orgId);
    const r = (await executeTool(ctx, 'get_available_slots', { listing_id: sold.id })) as R;
    expect(r.error).toBe('listing_not_available');
  });

  it('releases the reservation if the calendar write fails', async () => {
    const { ctx, l, slots } = await offered();
    ctxBundle.app.svc.calendar.createEvent = async () => {
      throw new Error('google down');
    };
    const r = (await executeTool(ctx, 'book_showing', {
      listing_id: l.id,
      starts_at: slots[0]!.starts_at,
      name: 'Jamie',
      phone: '+15125550888',
    })) as R;
    expect(r.booked).toBe(false);
    expect(r.error).toBe('calendar_error');
    const active = await ctxBundle.store.select('showings', {
      where: { starts_at: new Date(slots[0]!.starts_at).toISOString(), status: 'scheduled' },
    });
    expect(active).toHaveLength(0);
  });
});

describe('log_open_question / transfer / end_call', () => {
  it('logs an open question and tells the model to promise a follow-up', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    const l = await firstActiveSale();
    const r = (await executeTool(ctx, 'log_open_question', {
      question: 'What are the property taxes?',
      listing_id: l.id,
    })) as R;
    expect(r.logged).toBe(true);
    const rows = await ctxBundle.store.select('open_questions', {
      where: { organization_id: ctxBundle.orgId },
    });
    expect(rows.some((q) => q.question.includes('property taxes'))).toBe(true);
  });

  it('transfers only when rules allow', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    let transferredTo = '';
    ctx.hooks.transfer = async (_r, to) => void (transferredTo = to);
    await ctxBundle.store.update(
      'assistant_configs',
      { organization_id: ctxBundle.orgId },
      {
        transfer_rules: {
          allow_transfer: false,
          transfer_during_hours_only: false,
          hot_lead_transfer: false,
        },
      },
    );
    const denied = (await executeTool(ctx, 'transfer_to_agent', { reason: 'wants a human' })) as R;
    expect(denied.transferred).toBe(false);
    expect(transferredTo).toBe('');
    await ctxBundle.store.update(
      'assistant_configs',
      { organization_id: ctxBundle.orgId },
      {
        transfer_rules: {
          allow_transfer: true,
          transfer_during_hours_only: false,
          hot_lead_transfer: false,
        },
      },
    );
    const ok = (await executeTool(ctx, 'transfer_to_agent', { reason: 'wants a human' })) as R;
    expect(ok.transferred).toBe(true);
    expect(transferredTo).toBe('+15125550142');
    expect(ctx.state.outcome).toBe('transferred');
  });

  it('blocks transfers outside business hours when the rule says so', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    ctx.hooks.transfer = async () => undefined;
    ctx.now = () => new Date('2026-12-13T05:00:00Z'); // Saturday 23:00 Chicago-ish → closed (Sat closes 14:00)
    const r = (await executeTool(ctx, 'transfer_to_agent', { reason: 'help' })) as R;
    expect(r.transferred).toBe(false);
  });

  it('end_call keeps showing_booked as the outcome and fires the hangup hook', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    ctx.state.outcome = 'showing_booked';
    let hung = '';
    ctx.hooks.endCall = async (o) => void (hung = o);
    await executeTool(ctx, 'end_call', { outcome: 'info_provided' });
    expect(hung).toBe('showing_booked');
    expect(ctx.state.ended).toBe(true);
  });

  it('unknown tools and malformed JSON are handled', async () => {
    const ctx = makeCtx(ctxBundle.app, ctxBundle.orgId);
    expect(((await executeTool(ctx, 'drop_database', {})) as R).error).toBe('unknown_tool');
    expect(((await executeTool(ctx, 'save_lead_info', '{not json')) as R).error).toBe(
      'invalid_arguments',
    );
  });
});
