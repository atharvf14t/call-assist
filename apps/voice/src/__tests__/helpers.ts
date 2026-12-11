import {
  applySeed,
  buildSeed,
  buildServices,
  createLogger,
  MemoryStore,
  noopLogger,
  parseEnv,
  voiceEnvSchema,
  DEMO_ORG_ID,
  DEMO_PHONE,
  type VoiceEnv,
} from '@estate/shared';
import type { AppContext } from '../app-context';
import type {
  IncomingCall,
  ProviderConnection,
  ProviderEvent,
  SessionSetup,
  VoiceProvider,
} from '../providers';

export const TWILIO_TOKEN = 'test_twilio_auth_token_0123456789';
export const OPENAI_SECRET =
  'whsec_' + Buffer.from('openai-test-secret-value-1234567890').toString('base64');

export function testEnv(over: Record<string, string> = {}): VoiceEnv {
  return parseEnv(voiceEnvSchema, {
    APP_ENV: 'test',
    FORCE_MOCK: 'false',
    PUBLIC_VOICE_URL: 'https://voice.example.test',
    TWILIO_ACCOUNT_SID: 'ACtest00000000000000000000000000aa',
    TWILIO_AUTH_TOKEN: TWILIO_TOKEN,
    OPENAI_WEBHOOK_SECRET: OPENAI_SECRET,
    INTERNAL_API_SECRET: 'internal-secret-123456',
    OPENAI_PROJECT_ID: 'proj_test',
    ...over,
  });
}

export async function testContext(
  over: Partial<AppContext> = {},
  envOver: Record<string, string> = {},
): Promise<AppContext> {
  const env = testEnv(envOver);
  const store = new MemoryStore();
  await applySeed(store, buildSeed(new Date()));
  const log = process.env.TEST_LOGS ? createLogger({ app: 'test' }, 'debug') : noopLogger;
  const app = buildServices(env, store, log);
  return { env, log, store, db: null, app, twilio: null, canVerifyTwilio: true, ...over };
}
export { DEMO_ORG_ID, DEMO_PHONE };

/** Scripted provider: records calls, lets tests push events and resolve tool results. */
export class FakeProvider implements VoiceProvider {
  readonly name = 'gpt-live' as const;
  readonly incomingEventTypes = ['live.transport.incoming'] as const;
  accepted: { call: IncomingCall; setup: SessionSetup }[] = [];
  rejected: { call: IncomingCall; status: number }[] = [];
  hungUp: IncomingCall[] = [];
  toolResults: { callId: string; output: string }[] = [];
  instructions: string[] = [];
  emit: (e: ProviderEvent) => void = () => undefined;
  failAccept = false;
  failConnect = false;
  closed = false;

  sipUri(): string {
    return 'sip:proj_test@sip.api.openai.com;transport=tls';
  }
  parseIncoming(event: unknown): IncomingCall | null {
    const e = event as {
      type?: string;
      data?: { session_id?: string; sip_headers?: { name: string; value: string }[] };
    };
    if (e.type !== 'live.transport.incoming' || !e.data?.session_id) return null;
    const headers: Record<string, string> = {};
    for (const h of e.data.sip_headers ?? []) headers[h.name.toLowerCase()] = h.value;
    return { sessionId: e.data.session_id, headers, from: headers['x-from'] ?? null, to: null };
  }
  async accept(call: IncomingCall, setup: SessionSetup): Promise<void> {
    if (this.failAccept) throw new Error('accept boom');
    this.accepted.push({ call, setup });
  }
  async reject(call: IncomingCall, status: number): Promise<void> {
    this.rejected.push({ call, status });
  }
  async hangup(call: IncomingCall): Promise<void> {
    this.hungUp.push(call);
    // A real provider emits session.closed after hangup.
    setTimeout(() => this.emit({ type: 'closed', reason: 'hangup', seconds: 42 }), 5);
  }
  async connect(
    _call: IncomingCall,
    onEvent: (e: ProviderEvent) => void,
  ): Promise<ProviderConnection> {
    if (this.failConnect) throw new Error('connect boom');
    this.emit = onEvent;
    return {
      submitToolResult: (callId, output) => this.toolResults.push({ callId, output }),
      sendInstruction: (t) => this.instructions.push(t),
      close: () => (this.closed = true),
    };
  }
}

export const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor timed out');
};
