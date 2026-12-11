import type { DataStore } from './store';
import type { Logger } from './util';

export interface PurgeResult {
  calls: number;
  recordings: number;
  notifications: number;
}

export interface PurgeOptions {
  /** Deletes a stored recording by reference (e.g. `storage://recordings/org/call.mp3`). */
  removeRecording?: (ref: string) => Promise<void>;
  /** Max calls deleted per organization per run, so one sweep never runs long. */
  batch?: number;
  log?: Logger;
}

/**
 * Enforces each organization's `data_retention_days`: deletes expired calls (their transcript, summary and events
 * go with them via cascade), the stored call/voicemail audio, and old notification rows.
 * Leads, listings and showings are the agent's CRM data and are kept; showings/notifications only lose their call link.
 * Safe to run repeatedly and from several instances.
 */
export async function purgeExpiredData(
  store: DataStore,
  opts: PurgeOptions = {},
  now: Date = new Date(),
): Promise<PurgeResult> {
  const out: PurgeResult = { calls: 0, recordings: 0, notifications: 0 };
  const orgs = await store.select('organizations');
  for (const org of orgs) {
    const cutoff = new Date(now.getTime() - org.data_retention_days * 86_400_000).toISOString();
    const expired = await store.select('calls', {
      lt: { started_at: cutoff },
      where: { organization_id: org.id },
      orderBy: ['started_at', 'asc'],
      limit: opts.batch ?? 200,
    });
    for (const call of expired) {
      // Delete audio first: if that fails we keep the row so the next run retries instead of orphaning the file.
      let audioOk = true;
      for (const ref of [call.recording_url, call.voicemail_url]) {
        if (!ref?.startsWith('storage://') || !opts.removeRecording) continue;
        try {
          await opts.removeRecording(ref);
          out.recordings++;
        } catch (err) {
          audioOk = false;
          opts.log?.error(
            { err: String(err), callId: call.id },
            'retention: recording delete failed; will retry',
          );
        }
      }
      if (!audioOk) continue;
      await store.remove('calls', { id: call.id });
      out.calls++;
    }
    const oldNotes = await store.select('notifications', {
      lt: { created_at: cutoff },
      where: { organization_id: org.id },
      limit: opts.batch ?? 200,
    });
    for (const n of oldNotes) {
      await store.remove('notifications', { id: n.id });
      out.notifications++;
    }
  }
  if (out.calls || out.notifications) opts.log?.info({ ...out }, 'retention purge complete');
  return out;
}
