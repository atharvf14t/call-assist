import { redirect } from 'next/navigation';
import { repo } from '@estate/shared';
import { getContextAllowNoOrg } from '@/lib/context';
import { Wizard } from './wizard';

export const metadata = { title: 'Set up EstateLine' };

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ calendar?: string; step?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await getContextAllowNoOrg();
  const has = Boolean(ctx.org);
  const [cal, phone, listings] = has
    ? await Promise.all([
        repo.calendar(ctx.store, ctx.org.id),
        repo.phone(ctx.store, ctx.org.id),
        ctx.store.select('listings', { where: { organization_id: ctx.org.id } }),
      ])
    : [null, null, []];
  const done = has && ctx.org.onboarding_step >= 4 && sp.step === undefined;
  if (done) redirect('/dashboard');
  const initial = has
    ? Math.min(Number(sp.step ?? (sp.calendar ? 1 : ctx.org.onboarding_step)), 3)
    : 0;
  return (
    <Wizard
      initialStep={Math.max(0, initial)}
      org={
        has
          ? {
              name: ctx.org.name,
              timezone: ctx.org.timezone,
              ownerPhone: ctx.org.owner_phone,
              ownerEmail: ctx.org.owner_email ?? ctx.user.email,
            }
          : { name: '', timezone: 'America/Chicago', ownerPhone: null, ownerEmail: ctx.user.email }
      }
      calendar={cal ? { email: cal.account_email } : null}
      listingCount={listings.length}
      phone={phone ? { e164: phone.e164, forward: phone.forward_to_number } : null}
      mock={ctx.mode === 'mock'}
      flash={sp.calendar ?? null}
    />
  );
}
