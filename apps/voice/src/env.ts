import { capabilities, parseEnv, voiceEnvSchema, type VoiceEnv } from '@estate/shared';

/** Parses and cross-validates the voice server environment. Throws one readable error listing every problem. */
export function loadEnv(source: Record<string, string | undefined> = process.env): VoiceEnv {
  const env = parseEnv(voiceEnvSchema, source);
  const problems: string[] = [];
  const caps = capabilities({ ...env, SUPABASE_URL: env.SUPABASE_URL });
  const prod = env.APP_ENV === 'production';

  if (!env.FORCE_MOCK) {
    if (caps.openai) {
      if (!env.OPENAI_WEBHOOK_SECRET)
        problems.push(
          'OPENAI_WEBHOOK_SECRET is required when OPENAI_API_KEY is set (it verifies incoming-call webhooks).',
        );
      if (!env.OPENAI_PROJECT_ID)
        problems.push(
          'OPENAI_PROJECT_ID is required when OPENAI_API_KEY is set (Twilio dials sip:<project id>@sip.api.openai.com).',
        );
      if (env.OPENAI_WEBHOOK_SECRET && !env.OPENAI_WEBHOOK_SECRET.startsWith('whsec_'))
        problems.push('OPENAI_WEBHOOK_SECRET should start with "whsec_".');
    }
    if (prod && !caps.twilio)
      problems.push(
        'TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are required in production (webhook signature validation).',
      );
    if (prod && !caps.supabase)
      problems.push('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in production.');
    if (prod && !env.INTERNAL_API_SECRET)
      problems.push(
        'INTERNAL_API_SECRET is required in production (protects /internal/* endpoints).',
      );
    if (prod && env.PUBLIC_VOICE_URL.startsWith('http://'))
      problems.push(
        'PUBLIC_VOICE_URL must be https in production: Twilio signs the exact public URL.',
      );
  }
  if (problems.length)
    throw new Error(
      `Invalid voice server configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
  return env;
}
