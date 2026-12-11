import { z } from 'zod';

const emptyToUndef = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const opt = <T extends z.ZodType>(s: T) => z.preprocess(emptyToUndef, s.optional());
const num = (def: number) => z.preprocess(emptyToUndef, z.coerce.number().default(def));
const bool = (def: boolean) =>
  z.preprocess(
    emptyToUndef,
    z
      .enum(['true', 'false'])
      .default(def ? 'true' : 'false')
      .transform((v) => v === 'true'),
  );

/** Variables shared by web and voice. */
const common = {
  APP_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SUPABASE_URL: opt(z.string().url()),
  SUPABASE_SERVICE_ROLE_KEY: opt(z.string().min(10)),
  OPENAI_API_KEY: opt(z.string().min(10)),
  OPENAI_PROJECT_ID: opt(z.string()),
  OPENAI_WEBHOOK_SECRET: opt(z.string()),
  LIVE_MODEL: z.preprocess(emptyToUndef, z.string().default('gpt-live-1.1')),
  LIVE_VOICE: z.preprocess(emptyToUndef, z.string().default('marin')),
  LIVE_BACKEND_MODEL: z.preprocess(emptyToUndef, z.string().default('gpt-6-luna')),
  VOICE_PROVIDER: z.preprocess(
    emptyToUndef,
    z.enum(['gpt-live', 'openai-realtime']).default('gpt-live'),
  ),
  REALTIME_MODEL: z.preprocess(emptyToUndef, z.string().default('gpt-realtime-2.1')),
  SUMMARY_MODEL: z.preprocess(emptyToUndef, z.string().default('gpt-6-luna')),
  ASSISTANT_TEXT_MODEL: z.preprocess(emptyToUndef, z.string().default('gpt-6-luna')),
  EMBEDDING_MODEL: z.preprocess(emptyToUndef, z.string().default('text-embedding-3-small')),
  TWILIO_ACCOUNT_SID: opt(z.string()),
  TWILIO_AUTH_TOKEN: opt(z.string()),
  TWILIO_SMS_FROM: opt(z.string()),
  RESEND_API_KEY: opt(z.string()),
  EMAIL_FROM: z.preprocess(emptyToUndef, z.string().default('EstateLine <alerts@example.com>')),
  GOOGLE_CLIENT_ID: opt(z.string()),
  GOOGLE_CLIENT_SECRET: opt(z.string()),
  /** 32-byte key, base64 or hex, used for AES-256-GCM on stored OAuth tokens. */
  ENCRYPTION_KEY: opt(z.string().min(32)),
  INTERNAL_API_SECRET: opt(z.string().min(16)),
  MAX_DAILY_SPEND_USD: num(50),
  RATE_TELEPHONY_PER_MIN: num(0.0085),
  RATE_VOICE_PER_MIN: num(0.1),
  RATE_ANALYSIS_PER_CALL: num(0.01),
  AGENCY_ADMIN_EMAIL: opt(z.string().email()),
  AGENCY_ADMIN_PHONE: opt(z.string()),
  FORCE_MOCK: bool(false),
};

export const sharedEnvSchema = z.object(common);

export const voiceEnvSchema = z.object({
  ...common,
  PORT: num(8080),
  /** Public https URL of the voice server (used to validate Twilio signatures). */
  PUBLIC_VOICE_URL: z.string().url().default('http://localhost:8080'),
  OPENAI_SIP_HOST: z.preprocess(emptyToUndef, z.string().default('sip.api.openai.com')),
  LOG_LEVEL: z.preprocess(emptyToUndef, z.string().default('info')),
  RATE_LIMIT_PER_MIN: num(300),
  /** If the voice stack takes longer than this to connect, fall back to the agent. */
  CONNECT_TIMEOUT_MS: num(8000),
  WEB_APP_URL: z.string().url().default('http://localhost:3000'),
});

export const webEnvSchema = z.object({
  ...common,
  NEXT_PUBLIC_SUPABASE_URL: opt(z.string().url()),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: opt(z.string().min(10)),
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  VOICE_SERVER_URL: z.string().url().default('http://localhost:8080'),
});

export type VoiceEnv = z.infer<typeof voiceEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type SharedEnv = z.infer<typeof sharedEnvSchema>;

export function parseEnv<T extends z.ZodType>(
  schema: T,
  source: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${lines}`);
  }
  return result.data;
}

export interface Capabilities {
  supabase: boolean;
  openai: boolean;
  twilio: boolean;
  google: boolean;
  resend: boolean;
  /** true when anything is missing and a mock stands in */
  mock: boolean;
}

export function capabilities(
  env: SharedEnv & { NEXT_PUBLIC_SUPABASE_URL?: string; NEXT_PUBLIC_SUPABASE_ANON_KEY?: string },
): Capabilities {
  if (env.FORCE_MOCK) {
    return {
      supabase: false,
      openai: false,
      twilio: false,
      google: false,
      resend: false,
      mock: true,
    };
  }
  const supabase = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const openai = Boolean(env.OPENAI_API_KEY);
  const twilio = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN);
  const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ENCRYPTION_KEY);
  const resend = Boolean(env.RESEND_API_KEY);
  return {
    supabase,
    openai,
    twilio,
    google,
    resend,
    mock: !(supabase && openai && twilio && google),
  };
}
