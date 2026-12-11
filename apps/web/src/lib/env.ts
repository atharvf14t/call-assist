import { capabilities, parseEnv, webEnvSchema, type WebEnv } from '@estate/shared';

let cached: WebEnv | null = null;
/** Validated server environment (zod). Throws a readable error listing every bad variable. */
export function getEnv(): WebEnv {
  cached ??= parseEnv(webEnvSchema, process.env as Record<string, string | undefined>);
  return cached;
}

export function getCaps() {
  const env = getEnv();
  return capabilities({ ...env, SUPABASE_URL: env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL });
}

export function supabaseConfigured(): boolean {
  const env = getEnv();
  return (
    !env.FORCE_MOCK && Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  );
}
