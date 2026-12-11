import { formatSlotLabel } from './slots';
import { notifyLead, type Services } from './integrations';
import { repo } from './store';

export const REMINDER_LEAD_HOURS = 24;

/**
 * Texts each lead a reminder about a showing that starts within the next REMINDER_LEAD_HOURS.
 * Claims the row first (reminder_sent_at) so overlapping sweeps or several instances never double-send.
 * Showings booked less than the lead time ahead are reminded as soon as the next sweep runs.
 */
export async function sendDueReminders(
  svc: Services,
  now: Date = new Date(),
  leadHours = REMINDER_LEAD_HOURS,
): Promise<number> {
  const horizon = new Date(now.getTime() + leadHours * 3_600_000).toISOString();
  const due = await svc.store.select('showings', {
    where: { status: 'scheduled', reminder_sent_at: null },
    gt: { starts_at: now.toISOString() },
    lte: { starts_at: horizon },
    limit: 50,
  });
  let sent = 0;
  for (const sh of due) {
    const claimed = await svc.store.update(
      'showings',
      { id: sh.id, reminder_sent_at: null, status: 'scheduled' },
      { reminder_sent_at: now.toISOString() },
    );
    if (!claimed.length) continue;
    try {
      const [org, lead, listing] = await Promise.all([
        repo.org(svc.store, sh.organization_id),
        sh.lead_id ? repo.lead(svc.store, sh.organization_id, sh.lead_id) : null,
        sh.listing_id ? repo.listing(svc.store, sh.organization_id, sh.listing_id) : null,
      ]);
      if (!org || !lead?.phone || !listing) continue;
      const when = formatSlotLabel(new Date(sh.starts_at), org.timezone);
      const first = lead.name?.split(' ')[0];
      await notifyLead(
        svc,
        org,
        lead,
        'showing_reminder',
        `${first ? `Hi ${first}, a` : 'A'} reminder: your showing at ${listing.address} is ${when}. Call this number if you need to change it. — ${org.name}`,
      );
      sent++;
    } catch (err) {
      // Release the claim so the next sweep retries.
      svc.log.error({ err: String(err), showingId: sh.id }, 'reminder failed');
      await svc.store.update('showings', { id: sh.id }, { reminder_sent_at: null });
    }
  }
  return sent;
}
