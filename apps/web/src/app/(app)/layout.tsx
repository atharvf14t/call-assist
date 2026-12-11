import { getContext } from '@/lib/context';
import { AppShell } from '@/components/app/shell';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getContext();
  const [live, notes] = await Promise.all([
    ctx.store.select('calls', { where: { organization_id: ctx.org.id, status: 'in_progress' } }),
    ctx.store.select('notifications', {
      where: { organization_id: ctx.org.id, channel: 'in_app' },
      orderBy: ['created_at', 'desc'],
      limit: 12,
    }),
  ]);
  return (
    <AppShell
      orgs={ctx.orgs.map((o) => ({ id: o.id, name: o.name }))}
      orgId={ctx.org.id}
      isAgencyAdmin={ctx.isAgencyAdmin}
      user={{ name: ctx.user.name, email: ctx.user.email }}
      mock={ctx.mode === 'mock'}
      liveCount={live.length}
      notifications={notes.map((n) => ({
        id: n.id,
        subject: n.subject,
        body: n.body,
        read: Boolean(n.read_at),
        created_at: n.created_at,
      }))}
    >
      {children}
    </AppShell>
  );
}
