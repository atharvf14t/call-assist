'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  cancelShowing,
  listingEmbeddingText,
  normalizePhone,
  renderPrompt,
  rescheduleShowing,
  repo,
  type AssistantConfig,
  type Lead,
  type Listing,
  type Organization,
  type Stage,
} from '@estate/shared';
import { getContext, getContextAllowNoOrg, ORG_COOKIE, type AppContext } from '@/lib/context';
import { supabaseConfigured } from '@/lib/env';
import { createAdminClient, createUserClient } from '@/lib/supabase/server';

type Result<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

function fail(err: unknown): { ok: false; error: string } {
  if (
    err &&
    typeof err === 'object' &&
    'digest' in err &&
    String((err as { digest: string }).digest).startsWith('NEXT_REDIRECT')
  )
    throw err;
  return { ok: false, error: err instanceof Error ? err.message : String(err) };
}

// ═════════ Auth
export async function loginAction(_: unknown, form: FormData): Promise<Result> {
  if (!supabaseConfigured()) redirect('/dashboard');
  const parsed = z
    .object({ email: z.string().email(), password: z.string().min(6) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { ok: false, error: 'Enter a valid email and a password of at least 6 characters.' };
  const supabase = await createUserClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { ok: false, error: error.message };
  redirect('/dashboard');
}

export async function signupAction(_: unknown, form: FormData): Promise<Result> {
  if (!supabaseConfigured()) redirect('/onboarding');
  const parsed = z
    .object({
      email: z.string().email(),
      password: z.string().min(8),
      full_name: z.string().min(1),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return {
      ok: false,
      error: 'Name, a valid email and a password of 8+ characters are required.',
    };
  const supabase = await createUserClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: { data: { full_name: parsed.data.full_name } },
  });
  if (error) return { ok: false, error: error.message };
  if (!data.session)
    return { ok: false, error: 'Check your email to confirm your account, then sign in.' };
  redirect('/onboarding');
}

export async function logoutAction() {
  if (supabaseConfigured()) await (await createUserClient()).auth.signOut();
  redirect('/login');
}

export async function switchOrgAction(orgId: string) {
  const ctx = await getContext();
  if (!ctx.orgs.some((o) => o.id === orgId)) return;
  (await cookies()).set(ORG_COOKIE, orgId, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 90,
  });
  revalidatePath('/', 'layout');
}

// ═════════ Organization / onboarding
export async function createOrganizationAction(input: {
  name: string;
  timezone: string;
  ownerPhone?: string;
  ownerEmail?: string;
}): Promise<Result<{ id: string }>> {
  try {
    const p = z
      .object({
        name: z.string().min(2),
        timezone: z.string().min(3),
        ownerPhone: z.string().optional(),
        ownerEmail: z.string().email().optional().or(z.literal('')),
      })
      .parse(input);
    const ctx = await getContextAllowNoOrg();
    if (ctx.mode === 'mock') {
      const o = ctx.org;
      await ctx.store.update(
        'organizations',
        { id: o.id },
        {
          name: p.name,
          timezone: p.timezone,
          owner_phone: normalizePhone(p.ownerPhone) ?? o.owner_phone,
          owner_email: p.ownerEmail || o.owner_email,
          onboarding_step: 1,
        },
      );
      return { ok: true, data: { id: o.id } };
    }
    if (ctx.orgs.length) {
      await ctx.store.update(
        'organizations',
        { id: ctx.org.id },
        {
          name: p.name,
          timezone: p.timezone,
          owner_phone: normalizePhone(p.ownerPhone),
          owner_email: p.ownerEmail || ctx.user.email,
          onboarding_step: 1,
        },
      );
      return { ok: true, data: { id: ctx.org.id } };
    }
    const supabase = await createUserClient();
    const { data, error } = await supabase.rpc('create_organization', {
      p_name: p.name,
      p_timezone: p.timezone,
    });
    if (error) throw new Error(error.message);
    const org = data as Organization;
    await ctx.store.update(
      'organizations',
      { id: org.id },
      {
        owner_phone: normalizePhone(p.ownerPhone),
        owner_email: p.ownerEmail || ctx.user.email,
        onboarding_step: 1,
      },
    );
    (await cookies()).set(ORG_COOKIE, org.id, { path: '/', httpOnly: true, sameSite: 'lax' });
    revalidatePath('/', 'layout');
    return { ok: true, data: { id: org.id } };
  } catch (e) {
    return fail(e);
  }
}

export async function setOnboardingStepAction(step: number): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.update('organizations', { id: ctx.org.id }, { onboarding_step: step });
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const hoursSchema = z.record(
  z.string(),
  z.array(
    z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }),
  ),
);

export async function updateOrganizationAction(
  patch: Partial<
    Pick<
      Organization,
      | 'name'
      | 'timezone'
      | 'business_hours'
      | 'estimated_deal_value'
      | 'conversion_rate'
      | 'data_retention_days'
      | 'owner_phone'
      | 'owner_email'
      | 'cap_fallback'
    >
  >,
): Promise<Result> {
  try {
    const ctx = await requireOwner();
    const clean: Partial<Organization> = {};
    if (patch.name !== undefined) clean.name = z.string().min(2).parse(patch.name);
    if (patch.timezone !== undefined) clean.timezone = z.string().min(3).parse(patch.timezone);
    if (patch.business_hours !== undefined)
      clean.business_hours = hoursSchema.parse(
        patch.business_hours,
      ) as Organization['business_hours'];
    if (patch.estimated_deal_value !== undefined)
      clean.estimated_deal_value = z.coerce.number().min(0).parse(patch.estimated_deal_value);
    if (patch.conversion_rate !== undefined)
      clean.conversion_rate = z.coerce.number().min(0).max(1).parse(patch.conversion_rate);
    if (patch.data_retention_days !== undefined)
      clean.data_retention_days = z.coerce
        .number()
        .int()
        .min(7)
        .max(3650)
        .parse(patch.data_retention_days);
    if (patch.owner_phone !== undefined) clean.owner_phone = normalizePhone(patch.owner_phone);
    if (patch.owner_email !== undefined) clean.owner_email = patch.owner_email || null;
    if (patch.cap_fallback !== undefined)
      clean.cap_fallback = z.enum(['forward', 'voicemail']).parse(patch.cap_fallback);
    await ctx.store.update('organizations', { id: ctx.org.id }, clean);
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setMinuteCapAction(orgId: string, cap: number): Promise<Result> {
  try {
    const ctx = await getContext();
    if (!ctx.isAgencyAdmin)
      throw new Error('Only agency admins can change the monthly minute cap.');
    if (!ctx.orgs.some((o) => o.id === orgId)) throw new Error('Forbidden');
    const n = z.coerce.number().int().min(0).max(100000).parse(cap);
    await ctx.store.update('organizations', { id: orgId }, { monthly_minute_cap: n });
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function savePhoneAction(input: {
  e164?: string;
  forward_to_number: string;
}): Promise<Result> {
  try {
    const ctx = await requireOwner();
    const forward = normalizePhone(input.forward_to_number);
    if (!forward) throw new Error('Enter a valid phone number to forward calls to.');
    const existing = await repo.phone(ctx.store, ctx.org.id);
    if (existing)
      await ctx.store.update('phone_numbers', { id: existing.id }, { forward_to_number: forward });
    else if (input.e164)
      await ctx.store.insert('phone_numbers', {
        organization_id: ctx.org.id,
        e164: input.e164,
        twilio_sid: null,
        forward_to_number: forward,
      });
    await ctx.store.update('organizations', { id: ctx.org.id }, { owner_phone: forward });
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

async function requireOwner(): Promise<AppContext> {
  const ctx = await getContext();
  if (ctx.role === 'member') throw new Error('Only owners can change these settings.');
  return ctx;
}

// ═════════ Listings
const listingSchema = z.object({
  id: z.string().optional(),
  address: z.string().min(3),
  neighborhood: z.string().nullish(),
  city: z.string().nullish(),
  price: z.coerce.number().positive(),
  listing_type: z.enum(['sale', 'rent']),
  property_type: z.string().min(2),
  beds: z.coerce.number().nullish(),
  baths: z.coerce.number().nullish(),
  sqft: z.coerce.number().nullish(),
  lot_size: z.coerce.number().nullish(),
  year_built: z.coerce.number().nullish(),
  hoa_fees: z.coerce.number().nullish(),
  parking: z.string().nullish(),
  pet_policy: z.string().nullish(),
  amenities: z.array(z.string()).default([]),
  description: z.string().nullish(),
  status: z.enum(['active', 'pending', 'sold']).default('active'),
  photos: z.array(z.string()).default([]),
  showing_instructions: z.string().nullish(),
});
export type ListingInput = z.input<typeof listingSchema>;

/** Saves a listing and regenerates its embedding so semantic search stays current. */
async function saveListing(ctx: AppContext, input: ListingInput): Promise<Listing> {
  const p = listingSchema.parse(input);
  const nn = <T>(v: T | null | undefined) =>
    v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? null : v;
  const row = {
    organization_id: ctx.org.id,
    address: p.address,
    neighborhood: nn(p.neighborhood) as string | null,
    city: nn(p.city) as string | null,
    price: p.price,
    listing_type: p.listing_type,
    property_type: p.property_type,
    beds: nn(p.beds) as number | null,
    baths: nn(p.baths) as number | null,
    sqft: nn(p.sqft) as number | null,
    lot_size: nn(p.lot_size) as number | null,
    year_built: nn(p.year_built) as number | null,
    hoa_fees: nn(p.hoa_fees) as number | null,
    parking: nn(p.parking) as string | null,
    pet_policy: nn(p.pet_policy) as string | null,
    amenities: p.amenities,
    description: nn(p.description) as string | null,
    status: p.status,
    photos: p.photos,
    showing_instructions: nn(p.showing_instructions) as string | null,
  };
  let saved: Listing;
  if (p.id) {
    const rows = await ctx.store.update('listings', { id: p.id, organization_id: ctx.org.id }, row);
    if (!rows[0]) throw new Error('Listing not found');
    saved = rows[0];
  } else saved = await ctx.store.insert('listings', row as Partial<Listing>);
  try {
    const embedding = await ctx.app.embedder.embed(listingEmbeddingText(saved));
    await ctx.admin.update('listings', { id: saved.id }, { embedding });
  } catch (err) {
    ctx.app.svc.log.error({ err: String(err), listing: saved.id }, 'embedding regeneration failed');
  }
  return saved;
}

export async function saveListingAction(input: ListingInput): Promise<Result<{ id: string }>> {
  try {
    const ctx = await getContext();
    const saved = await saveListing(ctx, input);
    revalidatePath('/listings');
    return { ok: true, data: { id: saved.id } };
  } catch (e) {
    return fail(e);
  }
}

export async function importListingsAction(
  rows: ListingInput[],
): Promise<Result<{ imported: number; failed: { row: number; error: string }[] }>> {
  try {
    const ctx = await getContext();
    let imported = 0;
    const failed: { row: number; error: string }[] = [];
    for (const [i, r] of rows.entries()) {
      try {
        await saveListing(ctx, { ...r, id: undefined });
        imported++;
      } catch (e) {
        failed.push({
          row: i + 1,
          error:
            e instanceof z.ZodError
              ? e.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join(', ')
              : String(e),
        });
      }
    }
    revalidatePath('/listings');
    return { ok: true, data: { imported, failed } };
  } catch (e) {
    return fail(e);
  }
}

export async function setListingStatusAction(
  id: string,
  status: Listing['status'],
): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.update(
      'listings',
      { id, organization_id: ctx.org.id },
      { status: z.enum(['active', 'pending', 'sold']).parse(status) },
    );
    revalidatePath('/listings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteListingAction(id: string): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.remove('listings', { id, organization_id: ctx.org.id });
    revalidatePath('/listings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ═════════ Leads
export async function setLeadStageAction(id: string, stage: Stage): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.update('leads', { id, organization_id: ctx.org.id }, { stage });
    revalidatePath('/leads');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const leadPatch = z.object({
  name: z.string().nullish(),
  phone: z.string().nullish(),
  email: z.string().email().nullish().or(z.literal('')),
  intent: z.enum(['buy', 'rent', 'sell', 'browsing']).nullish(),
  budget_min: z.coerce.number().nullish(),
  budget_max: z.coerce.number().nullish(),
  timeline: z.string().nullish(),
  beds_needed: z.coerce.number().nullish(),
  financing_status: z.string().nullish(),
  notes: z.string().nullish(),
  score: z.enum(['hot', 'warm', 'cold']).nullish(),
  preferred_areas: z.array(z.string()).optional(),
});

export async function updateLeadAction(
  id: string,
  patch: z.input<typeof leadPatch>,
): Promise<Result> {
  try {
    const ctx = await getContext();
    const p = leadPatch.parse(patch);
    const clean = Object.fromEntries(
      Object.entries(p).filter(
        ([, v]) => v !== undefined && !(typeof v === 'number' && Number.isNaN(v)),
      ),
    ) as Partial<Lead>;
    if (clean.phone) clean.phone = normalizePhone(clean.phone);
    if ((clean.email as unknown) === '') clean.email = null;
    await ctx.store.update('leads', { id, organization_id: ctx.org.id }, clean);
    revalidatePath(`/leads/${id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function createTaskAction(
  leadId: string | null,
  title: string,
  dueAt?: string,
): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.insert('lead_tasks', {
      organization_id: ctx.org.id,
      lead_id: leadId,
      title: z.string().min(2).parse(title),
      due_at: dueAt ?? null,
      done: false,
    });
    if (leadId) revalidatePath(`/leads/${leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function toggleTaskAction(id: string, done: boolean): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.update('lead_tasks', { id, organization_id: ctx.org.id }, { done });
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markCallSpamAction(callId: string, spam: boolean): Promise<Result> {
  try {
    const ctx = await getContext();
    const call = await repo.call(ctx.store, callId);
    if (!call || call.organization_id !== ctx.org.id) throw new Error('Call not found');
    await ctx.store.update('calls', { id: callId }, { is_spam: spam });
    if (call.lead_id) await ctx.store.update('leads', { id: call.lead_id }, { is_spam: spam });
    revalidatePath('/calls');
    revalidatePath(`/calls/${callId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ═════════ Showings
export async function cancelShowingAction(id: string): Promise<Result> {
  try {
    const ctx = await getContext();
    const r = await cancelShowing(ctx.app.svc, ctx.org.id, id);
    if (!r.ok) throw new Error(r.error);
    revalidatePath('/showings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function rescheduleShowingAction(id: string, startsAt: string): Promise<Result> {
  try {
    const ctx = await getContext();
    const r = await rescheduleShowing(ctx.app.svc, ctx.org.id, id, startsAt);
    if (!r.ok)
      throw new Error(
        r.error === 'slot_unavailable'
          ? 'That time is not available (calendar conflict, buffer or outside business hours).'
          : r.error,
      );
    revalidatePath('/showings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setShowingStatusAction(
  id: string,
  status: 'completed' | 'no_show',
): Promise<Result> {
  try {
    const ctx = await getContext();
    const [s] = await ctx.store.update('showings', { id, organization_id: ctx.org.id }, { status });
    if (s?.lead_id && status === 'completed')
      await ctx.store.update(
        'leads',
        { id: s.lead_id, stage: 'showing_booked' },
        { stage: 'showing_done' },
      );
    revalidatePath('/showings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ═════════ Assistant settings
const cfgSchema = z.object({
  greeting: z.string().min(2).max(500),
  ai_disclosure_text: z.string().min(2).max(500),
  recording_enabled: z.boolean(),
  recording_notice_text: z.string().max(500),
  voice: z.string().min(2),
  tone: z.string().min(2).max(200),
  qualification_questions: z.array(z.string().min(2)).max(12),
  faqs: z.array(z.object({ question: z.string().min(2), answer: z.string().min(2) })).max(40),
  business_hours_behavior: z.string(),
  transfer_rules: z.object({
    allow_transfer: z.boolean(),
    transfer_during_hours_only: z.boolean(),
    hot_lead_transfer: z.boolean(),
  }),
  showing_duration_minutes: z.coerce.number().int().min(10).max(240),
  buffer_minutes: z.coerce.number().int().min(0).max(120),
  min_notice_hours: z.coerce.number().int().min(0).max(168),
  after_hours_behavior: z.enum(['ai_full', 'ai_message_only', 'forward']),
});

export async function saveAssistantConfigAction(input: z.input<typeof cfgSchema>): Promise<Result> {
  try {
    const ctx = await requireOwner();
    const p = cfgSchema.parse(input);
    await ctx.store.update(
      'assistant_configs',
      { organization_id: ctx.org.id },
      { ...(p as Partial<AssistantConfig>), updated_at: new Date().toISOString() },
    );
    revalidatePath('/assistant');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markNotificationsReadAction(): Promise<Result> {
  try {
    const ctx = await getContext();
    await ctx.store.update(
      'notifications',
      { organization_id: ctx.org.id, channel: 'in_app', read_at: null },
      { read_at: new Date().toISOString() },
    );
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Renders the live system-prompt preview for an unsaved assistant config draft. */
export async function previewPromptAction(
  draft: Partial<AssistantConfig>,
  businessHours?: Organization['business_hours'],
): Promise<Result<{ voice: string; backend: string; opening: string; version: string }>> {
  try {
    const ctx = await getContext();
    const saved = await repo.config(ctx.store, ctx.org.id);
    if (!saved) throw new Error('Assistant is not configured yet.');
    const rendered = renderPrompt({
      org: {
        name: ctx.org.name,
        timezone: ctx.org.timezone,
        business_hours: businessHours ?? ctx.org.business_hours,
      },
      cfg: { ...saved, ...draft },
    });
    return {
      ok: true,
      data: {
        voice: rendered.voice,
        backend: rendered.backend,
        opening: rendered.openingLine,
        version: rendered.version,
      },
    };
  } catch (e) {
    return fail(e);
  }
}

// ═════════ Integrations & team
export async function disconnectCalendarAction(): Promise<Result> {
  try {
    const ctx = await requireOwner();
    await ctx.admin.remove('calendar_connections', { organization_id: ctx.org.id });
    revalidatePath('/settings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function inviteMemberAction(email: string, role: 'owner' | 'member'): Promise<Result> {
  try {
    const ctx = await requireOwner();
    const addr = z.string().email().parse(email.trim().toLowerCase());
    if (ctx.mode === 'mock') return { ok: true };
    const admin = createAdminClient();
    if (!admin) throw new Error('Supabase service role is not configured.');
    const invited = await admin.auth.admin.inviteUserByEmail(addr, {
      redirectTo: `${process.env.NEXT_PUBLIC_APP_URL ?? ''}/dashboard`,
    });
    let userId = invited.data.user?.id;
    if (!userId) {
      // Already registered: look the user up instead.
      const list = await admin.auth.admin.listUsers({ perPage: 1000 });
      userId = list.data.users.find((u) => u.email?.toLowerCase() === addr)?.id;
    }
    if (!userId) throw new Error(invited.error?.message ?? 'Could not invite that user.');
    const { error } = await admin
      .from('memberships')
      .upsert(
        { user_id: userId, organization_id: ctx.org.id, role },
        { onConflict: 'user_id,organization_id' },
      );
    if (error) throw new Error(error.message);
    revalidatePath('/settings');
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
