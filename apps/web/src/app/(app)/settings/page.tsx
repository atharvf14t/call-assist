import { monthStart, repo, usageSnapshot } from '@estate/shared';
import { getContext } from '@/lib/context';
import { getCaps } from '@/lib/env';
import { createAdminClient } from '@/lib/supabase/server';
import { PageHeader } from '@/components/ui/all';
import { SettingsClient, type Member, type ClientRow } from './settings-client';

export const metadata = { title: 'Settings' };

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ calendar?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await getContext();
  const caps = getCaps();
  const [phone, cal] = await Promise.all([
    repo.phone(ctx.store, ctx.org.id),
    repo.calendar(ctx.store, ctx.org.id),
  ]);

  let members: Member[] = [];
  if (ctx.mode === 'mock') {
    members = [
      { id: 'u1', name: ctx.user.name, email: ctx.user.email, role: 'agency_admin' },
      { id: 'u2', name: 'Sam Rivera', email: 'sam@maplecorealty.com', role: 'member' },
    ];
  } else {
    const admin = createAdminClient();
    const { data } = admin
      ? await admin
          .from('memberships')
          .select('user_id, role, profiles(full_name, email)')
          .eq('organization_id', ctx.org.id)
      : { data: [] };
    members = (
      (data ?? []) as unknown as {
        user_id: string;
        role: Member['role'];
        profiles: { full_name: string | null; email: string | null } | null;
      }[]
    ).map((m) => ({
      id: m.user_id,
      name: m.profiles?.full_name ?? m.profiles?.email ?? 'Member',
      email: m.profiles?.email ?? '',
      role: m.role,
    }));
  }

  let clients: ClientRow[] = [];
  if (ctx.isAgencyAdmin) {
    const month = monthStart();
    clients = await Promise.all(
      ctx.orgs.map(async (o) => {
        const [u, p, callsThisMonth] = await Promise.all([
          repo.usage(ctx.store, o.id, month),
          repo.phone(ctx.store, o.id),
          ctx.store.select('calls', {
            where: { organization_id: o.id },
            gte: { started_at: `${month}T00:00:00Z` },
            limit: 5000,
          }),
        ]);
        const snap = usageSnapshot(o, u);
        return {
          id: o.id,
          name: o.name,
          number: p?.e164 ?? null,
          usedMinutes: snap.usedMinutes,
          cap: o.monthly_minute_cap,
          percent: snap.percent,
          state: snap.state,
          calls: callsThisMonth.length,
          cost: u?.cost_estimate ?? 0,
          active: o.id === ctx.org.id,
        };
      }),
    );
  }

  return (
    <>
      <PageHeader title="Settings" description={ctx.org.name} />
      <SettingsClient
        org={ctx.org}
        role={ctx.role}
        isAgencyAdmin={ctx.isAgencyAdmin}
        mock={ctx.mode === 'mock'}
        phone={phone ? { e164: phone.e164, forward: phone.forward_to_number } : null}
        calendar={cal ? { email: cal.account_email } : null}
        caps={{
          twilio: caps.twilio,
          openai: caps.openai,
          google: caps.google,
          resend: caps.resend,
          supabase: caps.supabase,
        }}
        members={members}
        clients={clients}
        flash={sp.calendar ?? sp.error ?? null}
      />
    </>
  );
}
