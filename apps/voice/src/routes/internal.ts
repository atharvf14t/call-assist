import type { FastifyInstance } from 'fastify';
import { constantTimeEquals } from '@estate/shared';
import type { AppContext } from '../app-context';
import { activeCalls } from '../call-session';

/** Server-to-server endpoints used by the dashboard. Guarded by INTERNAL_API_SECRET. */
export function registerInternalRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string }; Body: { by?: string } }>(
    '/internal/calls/:id/transfer',
    async (req, reply) => {
      const secret = ctx.env.INTERNAL_API_SECRET;
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!secret || !token || !constantTimeEquals(token, secret))
        return reply.code(401).send({ ok: false, message: 'Unauthorized' });
      const runtime = activeCalls.get(req.params.id);
      if (!runtime)
        return reply.code(404).send({ ok: false, message: 'Call is not live on this server' });
      const res = await runtime.manualTransfer(req.body?.by ?? 'dashboard');
      return reply.code(res.ok ? 200 : 409).send(res);
    },
  );
}
