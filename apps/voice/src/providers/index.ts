import type { Logger, VoiceEnv } from '@estate/shared';
import { GptLiveProvider } from './gpt-live';
import { OpenAIRealtimeProvider } from './openai-realtime';
import type { VoiceProvider } from './types';

export * from './types';
export { GptLiveProvider } from './gpt-live';
export { OpenAIRealtimeProvider } from './openai-realtime';

/** Chooses the voice stack from VOICE_PROVIDER. Returns null when OpenAI isn't configured (calls then forward to the agent). */
export function createProvider(env: VoiceEnv, log: Logger): VoiceProvider | null {
  if (env.FORCE_MOCK || !env.OPENAI_API_KEY || !env.OPENAI_PROJECT_ID) return null;
  const common = {
    apiKey: env.OPENAI_API_KEY,
    projectId: env.OPENAI_PROJECT_ID,
    sipHost: env.OPENAI_SIP_HOST,
    log,
  };
  return env.VOICE_PROVIDER === 'openai-realtime'
    ? new OpenAIRealtimeProvider({ ...common, model: env.REALTIME_MODEL })
    : new GptLiveProvider({
        ...common,
        model: env.LIVE_MODEL,
        backendModel: env.LIVE_BACKEND_MODEL,
      });
}
