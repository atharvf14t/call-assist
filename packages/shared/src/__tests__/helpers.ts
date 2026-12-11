import { MemoryStore } from '../memory-store';
import { applySeed, buildSeed, DEMO_ORG_ID } from '../seed';
import { buildServices } from '../services';
import { parseEnv, sharedEnvSchema } from '../env';
import { newCallState, type ToolContext } from '../tools';
import { noopLogger } from '../util';

export async function makeApp(envOverrides: Record<string, string> = {}) {
  const store = new MemoryStore();
  await applySeed(store, buildSeed());
  const env = parseEnv(sharedEnvSchema, { FORCE_MOCK: 'true', ...envOverrides });
  // fresh mock singletons per test file
  (globalThis as unknown as { __estateMocks?: unknown }).__estateMocks = undefined;
  const app = buildServices(env, store, noopLogger);
  return { app, store, orgId: DEMO_ORG_ID };
}

export function makeCtx(
  app: Awaited<ReturnType<typeof makeApp>>['app'],
  orgId: string,
  callerPhone: string | null = '+15125559999',
  callId: string | null = null,
): ToolContext {
  return {
    svc: app.svc,
    embedder: app.embedder,
    orgId,
    callId,
    callerPhone,
    state: newCallState(),
    hooks: {},
  };
}
