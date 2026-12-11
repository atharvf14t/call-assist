import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppContext } from './app-context';
import type { VoiceProvider } from './providers';
import { registerInternalRoutes } from './routes/internal';
import { registerOpenAIRoutes } from './routes/openai';
import { registerTwilioRoutes } from './routes/twilio';

export async function buildApp(
  ctx: AppContext,
  provider: VoiceProvider | null,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 1024 * 1024 });
  await app.register(formbody);
  await app.register(rateLimit, {
    max: ctx.env.RATE_LIMIT_PER_MIN,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/health',
  });

  app.addHook('onResponse', (req, reply, done) => {
    if (req.url !== '/health')
      ctx.log.info(
        {
          method: req.method,
          path: req.url.split('?')[0],
          status: reply.statusCode,
          ms: Math.round(reply.elapsedTime),
        },
        'request',
      );
    done();
  });
  app.setErrorHandler((error, req, reply) => {
    const err = error as Error & { statusCode?: number };
    ctx.log.error({ err: err.message, path: req.url }, 'unhandled route error');
    // Twilio expects TwiML on /twilio/*: fail safe by hanging up rather than leaving the caller in silence.
    if (req.url.startsWith('/twilio/voice'))
      return reply
        .code(200)
        .type('text/xml')
        .send(
          '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, something went wrong. Please try again shortly.</Say><Hangup/></Response>',
        );
    reply.code(err.statusCode ?? 500).send({ ok: false, message: 'Internal error' });
  });

  app.get('/health', async () => ({
    ok: true,
    provider: provider?.name ?? null,
    store: ctx.store.kind,
  }));
  registerTwilioRoutes(app, ctx, provider);
  registerOpenAIRoutes(app, ctx, provider);
  registerInternalRoutes(app, ctx);
  return app;
}
