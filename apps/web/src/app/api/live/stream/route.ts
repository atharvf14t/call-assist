import { getContextOrNull } from '@/lib/context';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Server-Sent Events feed used in demo mode (no Supabase Realtime available).
 * In Supabase mode the browser subscribes to Realtime directly and never calls this.
 */
export async function GET(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return new Response('Unauthorized', { status: 401 });
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) =>
        controller.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`));
      let lastEventId = 0;
      const seenCalls = new Map<string, string>();
      const tick = async () => {
        try {
          const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
          const calls = await ctx.store.select('calls', {
            where: { organization_id: ctx.org.id },
            gte: { started_at: cutoff },
            limit: 20,
          });
          for (const c of calls) {
            const sig = `${c.status}|${c.summary ?? ''}|${c.outcome ?? ''}|${c.postcall_status}|${c.duration_seconds}`;
            if (seenCalls.get(c.id) !== sig) {
              seenCalls.set(c.id, sig);
              send({ type: 'call', call: c });
            }
          }
          if (calls.length) {
            const events = await ctx.store.select('call_events', {
              where: { call_id: calls.map((c) => c.id) },
              gt: { id: lastEventId },
              orderBy: ['id', 'asc'],
              limit: 200,
            });
            for (const e of events) {
              lastEventId = Math.max(lastEventId, Number(e.id));
              send({ type: 'event', event: e });
            }
          }
        } catch {
          /* keep streaming */
        }
      };
      send({ type: 'hello' });
      // fast-forward the cursor so the snapshot (fetched separately) isn't replayed
      const existing = await ctx.store.select('call_events', {
        where: { organization_id: ctx.org.id },
        orderBy: ['id', 'desc'],
        limit: 1,
      });
      lastEventId = existing[0] ? Number(existing[0].id) : 0;
      await tick();
      timer = setInterval(tick, 400);
      req.signal.addEventListener('abort', () => {
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* closed */
        }
      });
    },
    cancel() {
      if (timer) clearInterval(timer);
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
