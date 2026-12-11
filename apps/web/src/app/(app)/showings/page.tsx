import { CalendarDays } from 'lucide-react';
import { getContext } from '@/lib/context';
import { PageHeader } from '@/components/ui/all';
import { ShowingsView, type ShowingItem } from './showings-view';

export const metadata = { title: 'Showings' };

export default async function ShowingsPage() {
  const ctx = await getContext();
  const [showings, listings, leads, conn] = await Promise.all([
    ctx.store.select('showings', {
      where: { organization_id: ctx.org.id },
      orderBy: ['starts_at', 'asc'],
      limit: 1000,
    }),
    ctx.store.select('listings', { where: { organization_id: ctx.org.id } }),
    ctx.store.select('leads', { where: { organization_id: ctx.org.id } }),
    ctx.store.select('calendar_connections', { where: { organization_id: ctx.org.id } }),
  ]);
  const L = new Map(listings.map((l) => [l.id, l]));
  const P = new Map(leads.map((l) => [l.id, l]));
  const items: ShowingItem[] = showings.map((s) => ({
    id: s.id,
    startsAt: s.starts_at,
    endsAt: s.ends_at,
    status: s.status,
    address: (s.listing_id && L.get(s.listing_id)?.address) || 'Showing',
    leadName: (s.lead_id && P.get(s.lead_id)?.name) || 'Unknown',
    leadPhone: (s.lead_id && P.get(s.lead_id)?.phone) || null,
    leadId: s.lead_id,
    synced: Boolean(s.google_event_id),
  }));
  return (
    <>
      <PageHeader
        title="Showings"
        description={
          conn.length
            ? 'Synced with your Google Calendar.'
            : 'Google Calendar is not connected. Showings are tracked here only.'
        }
        actions={<CalendarDays className="size-5 text-muted-foreground" />}
      />
      <ShowingsView items={items} tz={ctx.org.timezone} />
    </>
  );
}
