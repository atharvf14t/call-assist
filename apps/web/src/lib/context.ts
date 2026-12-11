import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  MemoryStore,
  SupabaseStore,
  applySeed,
  buildSeed,
  buildLiteOrgs,
  buildServices,
  createLogger,
  type AppServices,
  type DataStore,
  type Organization,
  type Role,
} from '@estate/shared';
import { getCaps, getEnv, supabaseConfigured } from './env';
import { createAdminClient, createUserClient } from './supabase/server';

export interface AppContext {
  mode: 'mock' | 'supabase';
  /** Store scoped to the signed-in user (RLS in Supabase mode). Use for reads. */
  store: DataStore;
  /** Privileged store (service role) for server-side side effects after authorisation. */
  admin: DataStore;
  app: AppServices;
  user: { id: string; email: string; name: string };
  isAgencyAdmin: boolean;
  role: Role;
  orgs: Organization[];
  org: Organization;
  caps: ReturnType<typeof getCaps>;
}

type G = typeof globalThis & { __estateMem?: Promise<MemoryStore> };

function memoryStore(): Promise<MemoryStore> {
  const g = globalThis as G;
  g.__estateMem ??= (async () => {
    const s = new MemoryStore();
    await applySeed(s, buildSeed());
    for (const lite of buildLiteOrgs()) await applySeed(s, lite);
    return s;
  })();
  return g.__estateMem;
}

export const ORG_COOKIE = 'estate_org';

/** Resolves the signed-in user, their organizations and the active one. Redirects when unauthenticated. */
async function resolveContext(opts: { allowNoOrg?: boolean }): Promise<AppContext> {
  const env = getEnv();
  const log = createLogger({ svc: 'web' });
  const jar = await cookies();
  const wanted = jar.get(ORG_COOKIE)?.value;
  const caps = getCaps();

  if (!supabaseConfigured()) {
    const store = await memoryStore();
    const orgs = await store.select('organizations', { orderBy: ['created_at', 'asc'] });
    const org = orgs.find((o) => o.id === wanted) ?? orgs[0]!;
    const app = buildServices({ ...env, FORCE_MOCK: true }, store, log);
    return {
      mode: 'mock',
      store,
      admin: store,
      app,
      user: { id: 'demo-user', email: 'demo@estateline.app', name: 'Jordan Ellis' },
      isAgencyAdmin: true,
      role: 'agency_admin',
      orgs,
      org,
      caps: { ...caps, mock: true },
    };
  }

  const userClient = await createUserClient();
  const { data } = await userClient.auth.getUser();
  if (!data.user) redirect('/login');
  const userStore = new SupabaseStore(userClient, { privileged: false });
  const adminClient = createAdminClient();
  const admin = adminClient ? new SupabaseStore(adminClient, { privileged: true }) : userStore;

  const memberships = await userClient
    .from('memberships')
    .select('organization_id, role')
    .eq('user_id', data.user.id);
  const rows = (memberships.data ?? []) as { organization_id: string; role: Role }[];
  const isAgencyAdmin = rows.some((m) => m.role === 'agency_admin');
  const orgs = await userStore.select('organizations', { orderBy: ['name', 'asc'] });
  if (!orgs.length) {
    if (opts.allowNoOrg) {
      const app = buildServices(env, admin, log);
      return {
        mode: 'supabase',
        store: userStore,
        admin,
        app,
        user: {
          id: data.user.id,
          email: data.user.email ?? '',
          name: (data.user.user_metadata?.full_name as string) ?? data.user.email ?? 'You',
        },
        isAgencyAdmin,
        role: 'owner',
        orgs: [],
        org: undefined as unknown as Organization,
        caps,
      };
    }
    redirect('/onboarding');
  }
  const org = orgs.find((o) => o.id === wanted) ?? orgs[0]!;
  const role =
    rows.find((m) => m.organization_id === org.id)?.role ??
    (isAgencyAdmin ? 'agency_admin' : 'member');
  const app = buildServices(env, admin, log);
  return {
    mode: 'supabase',
    store: userStore,
    admin,
    app,
    user: {
      id: data.user.id,
      email: data.user.email ?? '',
      name: (data.user.user_metadata?.full_name as string) ?? data.user.email ?? 'You',
    },
    isAgencyAdmin,
    role,
    orgs,
    org,
    caps,
  };
}

export const getContext = cache(() => resolveContext({}));
export const getContextAllowNoOrg = cache(() => resolveContext({ allowNoOrg: true }));

/** For route handlers: same as getContext but returns null instead of redirecting. */
export async function getContextOrNull(): Promise<AppContext | null> {
  try {
    return await getContext();
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'digest' in err &&
      String((err as { digest: string }).digest).startsWith('NEXT_REDIRECT')
    )
      return null;
    throw err;
  }
}

export function assertOrgAccess(ctx: AppContext, orgId: string): void {
  if (!ctx.orgs.some((o) => o.id === orgId))
    throw new Error('Forbidden: you do not have access to this organization');
}
