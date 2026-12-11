import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLogger } from '@estate/shared';
import { buildAppContext } from './app-context';
import { buildApp } from './app';
import { activeCalls } from './call-session';
import { loadEnv } from './env';
import { createProvider } from './providers';
import { startSweeper } from './sweeper';

/** Load `.env` from the repo root or the app folder (values already in the environment win). */
function loadDotEnv(): void {
  for (const f of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (!existsSync(f)) continue;
    try {
      process.loadEnvFile(f);
    } catch {
      // unreadable file: fall through to the real environment
    }
  }
}

async function main() {
  loadDotEnv();
  const env = loadEnv();
  const log = createLogger({ app: 'voice' }, env.LOG_LEVEL as 'info');
  const ctx = await buildAppContext(env, log);
  const provider = createProvider(env, log);
  if (!provider)
    log.warn(
      'OpenAI is not configured (or FORCE_MOCK is on): inbound calls will be forwarded to the agent.',
    );
  const app = await buildApp(ctx, provider);
  const stopSweeper = startSweeper(ctx);
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  log.info(
    {
      port: env.PORT,
      provider: provider?.name ?? null,
      store: ctx.store.kind,
      publicUrl: env.PUBLIC_VOICE_URL,
    },
    'voice server listening',
  );

  let shuttingDown = false;
  const shutdown = async (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(
      { sig, activeCalls: activeCalls.size },
      'shutting down: waiting for live calls to finish',
    );
    stopSweeper();
    await app.close(); // stop accepting new webhooks
    const deadline = Date.now() + 25_000;
    while (activeCalls.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => log.error({ err: String(err) }, 'unhandled rejection'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
