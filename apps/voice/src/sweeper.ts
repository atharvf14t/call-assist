import { processCompletedCall, purgeExpiredData, sendDueReminders } from '@estate/shared';
import type { AppContext } from './app-context';
import { activeCalls } from './call-session';

/**
 * Recovers calls orphaned by a restart/crash:
 *  - completed calls whose post-call analysis never ran (still `pending`), and
 *  - in-progress calls that no live runtime owns anymore.
 * Safe to run on every instance: processCompletedCall claims rows atomically.
 */
let lastPurge = 0;
const PURGE_EVERY_MS = 6 * 3_600_000;

export async function sweepOnce(
  ctx: AppContext,
  now = new Date(),
): Promise<{ analysed: number; closed: number; reminded: number; purged?: number }> {
  let analysed = 0;
  let closed = 0;
  const staleDone = new Date(now.getTime() - 2 * 60_000).toISOString();
  const pending = await ctx.store.select('calls', {
    where: { status: 'completed', postcall_status: 'pending' },
    lt: { ended_at: staleDone },
    limit: 25,
  });
  for (const c of pending) {
    if (activeCalls.has(c.id)) continue;
    const r = await processCompletedCall(ctx.app.postCallDeps, c.id);
    if (r.status !== 'skipped') analysed++;
  }
  const staleLive = new Date(now.getTime() - 40 * 60_000).toISOString();
  const orphans = await ctx.store.select('calls', {
    where: { status: 'in_progress' },
    lt: { started_at: staleLive },
    limit: 25,
  });
  for (const c of orphans) {
    if (activeCalls.has(c.id)) continue;
    const seconds = Math.round((now.getTime() - new Date(c.started_at).getTime()) / 1000);
    await ctx.store.update(
      'calls',
      { id: c.id },
      {
        status: 'completed',
        ended_at: now.toISOString(),
        duration_seconds: Math.min(seconds, 25 * 60),
      },
    );
    closed++;
  }
  // Showing reminders ride the same loop (idempotent, claimed per row).
  const reminded = await sendDueReminders(ctx.app.svc, now);
  // Data-retention purge, at most every few hours.
  let purged: number | undefined;
  if (now.getTime() - lastPurge >= PURGE_EVERY_MS) {
    lastPurge = now.getTime();
    const db = ctx.db;
    const r = await purgeExpiredData(
      ctx.store,
      {
        log: ctx.log,
        removeRecording: db
          ? async (ref) => {
              const { error } = await db.storage
                .from('recordings')
                .remove([ref.replace('storage://recordings/', '')]);
              if (error) throw new Error(error.message);
            }
          : undefined,
      },
      now,
    );
    purged = r.calls;
  }
  return { analysed, closed, reminded, purged };
}

/** Test helper. */
export const resetPurgeClock = () => {
  lastPurge = 0;
};

export function startSweeper(ctx: AppContext, everyMs = 60_000): () => void {
  const timer = setInterval(() => {
    sweepOnce(ctx).catch((err) => ctx.log.error({ err: String(err) }, 'sweeper failed'));
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
