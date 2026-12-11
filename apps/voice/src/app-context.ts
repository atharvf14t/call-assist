import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  applySeed,
  buildSeed,
  buildServices,
  capabilities,
  MemoryStore,
  SupabaseStore,
  type AppServices,
  type DataStore,
  type Logger,
  type VoiceEnv,
} from '@estate/shared';
import { TwilioRest } from './twilio-rest';

export interface AppContext {
  env: VoiceEnv;
  log: Logger;
  store: DataStore;
  /** Supabase client (service role) when configured: used for Storage uploads. */
  db: SupabaseClient | null;
  app: AppServices;
  twilio: TwilioRest | null;
  /** True when Twilio signatures can be verified. */
  canVerifyTwilio: boolean;
}

export async function buildAppContext(
  env: VoiceEnv,
  log: Logger,
  overrides: Partial<Pick<AppContext, 'store' | 'twilio'>> = {},
): Promise<AppContext> {
  const caps = capabilities(env);
  let db: SupabaseClient | null = null;
  let store: DataStore;
  if (overrides.store) store = overrides.store;
  else if (caps.supabase) {
    db = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    store = new SupabaseStore(db, { privileged: true });
  } else {
    // No database configured: run against an in-memory demo workspace so the server can be exercised locally.
    store = new MemoryStore();
    await applySeed(store, buildSeed(new Date()));
    log.warn(
      'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set: using an in-memory demo store (data is lost on restart and not shared with the dashboard).',
    );
  }
  const app = buildServices(env, store, log);
  const twilio =
    overrides.twilio !== undefined
      ? overrides.twilio
      : caps.twilio
        ? new TwilioRest(env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!)
        : null;
  return { env, log, store, db, app, twilio, canVerifyTwilio: Boolean(env.TWILIO_AUTH_TOKEN) };
}
