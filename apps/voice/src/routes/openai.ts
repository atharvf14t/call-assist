import type { FastifyInstance } from 'fastify';
import { verifyStandardWebhook } from '@estate/shared';
import type { AppContext } from '../app-context';
import { handleIncomingCall } from '../incoming';
import type { VoiceProvider } from '../providers';

/**
 * OpenAI webhooks. Signature is verified over the RAW body (Standard Webhooks), the event id is claimed for idempotency,
 * and we acknowledge immediately: accepting the call and attaching the sideband happen after the 200.
 */
export function registerOpenAIRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  provider: VoiceProvider | null,
): void {
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );

    scope.post('/openai/webhook', async (req, reply) => {
      const raw = typeof req.body === 'string' ? req.body : '';
      const secret = ctx.env.OPENAI_WEBHOOK_SECRET;
      if (!secret) {
        ctx.log.error('OPENAI_WEBHOOK_SECRET is not set; refusing webhook');
        return reply.code(503).send('Webhook secret not configured');
      }
      const h = req.headers;
      const ok = verifyStandardWebhook(
        secret,
        {
          'webhook-id': h['webhook-id'] as string | undefined,
          'webhook-timestamp': h['webhook-timestamp'] as string | undefined,
          'webhook-signature': h['webhook-signature'] as string | undefined,
        },
        raw,
      );
      if (!ok) {
        ctx.log.warn({ ip: req.ip }, 'rejected OpenAI webhook: bad signature');
        return reply.code(400).send('Invalid signature');
      }
      if (!provider) return reply.code(200).send('ok');

      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        return reply.code(400).send('Invalid JSON');
      }
      const id = (h['webhook-id'] as string | undefined) ?? (event as { id?: string }).id;
      if (id && !(await ctx.store.claimWebhook(`openai:${id}`, 'openai')))
        return reply.code(200).send('duplicate');

      const incoming = provider.parseIncoming(event);
      if (!incoming) return reply.code(200).send('ignored');
      reply.code(200).send('ok');
      // After the ack: the work that must happen within a couple of seconds of the ring.
      setImmediate(() => {
        handleIncomingCall(ctx, provider, incoming).catch((err) =>
          ctx.log.error({ err: String(err) }, 'handleIncomingCall crashed'),
        );
      });
    });
  });
}
