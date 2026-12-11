'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarCheck,
  Check,
  Home,
  Loader2,
  Phone,
  PhoneCall,
  Search,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, Field, Input, Select } from '@/components/ui/all';
import { SimulateButton } from '@/components/app/simulate-button';
import { CsvImport } from '@/app/(app)/listings/csv-import';
import { createOrganizationAction, savePhoneAction, setOnboardingStepAction } from '@/app/actions';
import { cn } from '@/lib/utils';
import { fmtPhone } from '@/lib/format';

const TZS = [
  ['America/New_York', 'Eastern'],
  ['America/Chicago', 'Central'],
  ['America/Denver', 'Mountain'],
  ['America/Phoenix', 'Arizona'],
  ['America/Los_Angeles', 'Pacific'],
  ['America/Anchorage', 'Alaska'],
  ['Pacific/Honolulu', 'Hawaii'],
];
const STEPS = [
  { title: 'Your business', icon: Building2 },
  { title: 'Calendar', icon: CalendarCheck },
  { title: 'Listings', icon: Home },
  { title: 'Phone & test', icon: Phone },
];

interface Props {
  initialStep: number;
  org: { name: string; timezone: string; ownerPhone: string | null; ownerEmail: string | null };
  calendar: { email: string | null } | null;
  listingCount: number;
  phone: { e164: string; forward: string | null } | null;
  mock: boolean;
  flash: string | null;
}

export function Wizard({ initialStep, org, calendar, listingCount, phone, mock, flash }: Props) {
  const router = useRouter();
  const [step, setStep] = React.useState(initialStep);
  const [pending, start] = React.useTransition();
  const [f, setF] = React.useState({
    name: org.name,
    timezone: org.timezone,
    phone: org.ownerPhone ?? '',
    email: org.ownerEmail ?? '',
  });
  const [fwd, setFwd] = React.useState(phone?.forward ?? org.ownerPhone ?? '');
  const [area, setArea] = React.useState('');
  const [found, setFound] = React.useState<
    { phoneNumber: string; friendly: string; locality: string }[] | null
  >(null);
  const [searching, setSearching] = React.useState(false);

  React.useEffect(() => {
    if (flash === 'connected') toast.success('Google Calendar connected');
    else if (flash)
      toast.error('Could not connect Google Calendar. You can retry later in Settings.');
  }, [flash]);

  const go = (n: number) => {
    setStep(n);
    window.scrollTo({ top: 0 });
  };
  const saveBusiness = () =>
    start(async () => {
      const r = await createOrganizationAction({
        name: f.name.trim(),
        timezone: f.timezone,
        ownerPhone: f.phone,
        ownerEmail: f.email,
      });
      if (!r.ok) return void toast.error(r.error ?? 'Could not save');
      await setOnboardingStepAction(1);
      router.refresh();
      go(1);
    });
  const next = (n: number) =>
    start(async () => {
      await setOnboardingStepAction(n);
      router.refresh();
      go(n);
    });
  const finish = () =>
    start(async () => {
      if (fwd && fwd !== (phone?.forward ?? '')) {
        const r = await savePhoneAction({ forward_to_number: fwd });
        if (!r.ok) return void toast.error(r.error ?? 'Check the forwarding number');
      }
      await setOnboardingStepAction(4);
      router.push('/dashboard');
      router.refresh();
    });
  const search = async () => {
    setSearching(true);
    try {
      const r = await fetch(`/api/numbers/search?areaCode=${area}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setFound(j.numbers);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };
  const buy = (n: string) =>
    start(async () => {
      const r = await fetch('/api/numbers/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: n }),
      });
      const j = await r.json();
      if (!r.ok) return void toast.error(j.error ?? 'Could not buy number');
      toast.success('Number added');
      router.refresh();
    });

  return (
    <div className="mx-auto min-h-dvh max-w-2xl px-4 py-10 sm:py-14">
      <div className="mb-8 text-center">
        <span className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground">
          <PhoneCall className="size-5" />
        </span>
        <h1 className="text-2xl font-semibold tracking-tight">
          Let&apos;s set up your receptionist
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          About three minutes. You can change everything later.
        </p>
      </div>
      <ol className="mb-8 flex items-center justify-between gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex flex-1 flex-col items-center gap-1.5 text-center">
            <span
              className={cn(
                'grid size-9 place-items-center rounded-full border text-sm font-semibold transition',
                i < step
                  ? 'border-accent bg-accent text-accent-foreground'
                  : i === step
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'text-muted-foreground',
              )}
            >
              {i < step ? <Check className="size-4" /> : i + 1}
            </span>
            <span
              className={cn(
                'text-xs font-medium',
                i === step ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {s.title}
            </span>
          </li>
        ))}
      </ol>

      <Card className="space-y-5 p-5 sm:p-7">
        {step === 0 && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Tell us about your business</h2>
              <p className="text-sm text-muted-foreground">
                Your assistant uses this in the greeting and to schedule in the right timezone.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Business or agent name" className="sm:col-span-2">
                <Input
                  value={f.name}
                  onChange={(e) => setF({ ...f, name: e.target.value })}
                  placeholder="Maple & Co. Realty"
                  autoFocus
                />
              </Field>
              <Field label="Timezone">
                <Select
                  value={f.timezone}
                  onChange={(e) => setF({ ...f, timezone: e.target.value })}
                >
                  {[...new Set([[f.timezone, f.timezone], ...TZS].map((t) => t.join('|')))].map(
                    (t) => {
                      const [v, l] = t.split('|');
                      return (
                        <option key={v} value={v}>
                          {l === v ? v : `${l} (${v})`}
                        </option>
                      );
                    },
                  )}
                </Select>
              </Field>
              <Field label="Your mobile" hint="For alerts and call transfers.">
                <Input
                  value={f.phone}
                  onChange={(e) => setF({ ...f, phone: e.target.value })}
                  placeholder="+1 512 555 0100"
                />
              </Field>
              <Field label="Your email" className="sm:col-span-2">
                <Input
                  type="email"
                  value={f.email}
                  onChange={(e) => setF({ ...f, email: e.target.value })}
                />
              </Field>
            </div>
            <div className="flex justify-end">
              <Button disabled={pending || f.name.trim().length < 2} onClick={saveBusiness}>
                {pending && <Loader2 className="animate-spin" />} Continue <ArrowRight />
              </Button>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Connect Google Calendar</h2>
              <p className="text-sm text-muted-foreground">
                So the assistant only offers times you are actually free, and books straight onto
                your calendar.
              </p>
            </div>
            {calendar ? (
              <p className="flex items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft p-3 text-sm font-medium">
                <Check className="size-4 text-accent" /> Connected as{' '}
                {calendar.email ?? 'your Google account'}
              </p>
            ) : (
              <Button
                variant="accent"
                size="lg"
                className="w-full"
                onClick={() => router.push('/api/google/connect?next=/onboarding')}
              >
                <CalendarCheck /> {mock ? 'Connect a demo calendar' : 'Connect Google Calendar'}
              </Button>
            )}
            <div className="flex justify-between">
              <Button variant="ghost" onClick={() => go(0)}>
                <ArrowLeft /> Back
              </Button>
              <Button
                disabled={pending}
                variant={calendar ? 'default' : 'outline'}
                onClick={() => next(2)}
              >
                {calendar ? 'Continue' : 'Skip for now'} <ArrowRight />
              </Button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Add your listings</h2>
              <p className="text-sm text-muted-foreground">
                Your assistant answers property questions only from these. Nothing is made up.
              </p>
            </div>
            <p className="rounded-xl border p-3 text-sm">
              <b>{listingCount}</b> listing{listingCount === 1 ? '' : 's'} added
            </p>
            <div className="flex flex-wrap gap-2">
              <CsvImport />
              <Button asChild variant="outline">
                <Link href="/listings/new">Add one manually</Link>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Manual add opens the full form. Come back via Settings to finish setup.
            </p>
            <div className="flex justify-between">
              <Button variant="ghost" onClick={() => go(1)}>
                <ArrowLeft /> Back
              </Button>
              <Button disabled={pending} onClick={() => next(3)}>
                Continue <ArrowRight />
              </Button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Phone number &amp; test call</h2>
              <p className="text-sm text-muted-foreground">
                Get a number for your assistant, or forward your existing one to it.
              </p>
            </div>
            {phone ? (
              <p className="flex items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft p-3 font-semibold">
                <Phone className="size-4 text-accent" /> {fmtPhone(phone.e164)}
              </p>
            ) : (
              <div className="space-y-3 rounded-xl border bg-secondary/30 p-3">
                <div className="flex gap-2">
                  <Input
                    className="max-w-[140px]"
                    value={area}
                    onChange={(e) => setArea(e.target.value.replace(/\D/g, '').slice(0, 3))}
                    placeholder="Area code"
                    aria-label="Area code"
                  />
                  <Button
                    variant="outline"
                    disabled={area.length !== 3 || searching}
                    onClick={search}
                  >
                    {searching ? <Loader2 className="animate-spin" /> : <Search />} Find numbers
                  </Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {found?.map((n) => (
                    <button
                      key={n.phoneNumber}
                      disabled={pending}
                      onClick={() => buy(n.phoneNumber)}
                      className="rounded-lg border bg-card p-3 text-left transition hover:border-accent"
                    >
                      <p className="font-semibold">{n.friendly}</p>
                      <p className="text-xs text-muted-foreground">{n.locality}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Field
              label="Forward-to number"
              hint="Calls go here if the assistant is unavailable, or a caller asks for you."
            >
              <Input
                value={fwd}
                onChange={(e) => setFwd(e.target.value)}
                placeholder="+1 512 555 0100"
              />
            </Field>
            <div className="rounded-xl border border-dashed p-4">
              <p className="text-sm font-medium">Try it now</p>
              <p className="mb-3 text-xs text-muted-foreground">
                {phone && !mock
                  ? `Call ${fmtPhone(phone.e164)} from your mobile, or run a simulated call.`
                  : 'Run a simulated inbound call and watch it appear live.'}
              </p>
              <SimulateButton variant="accent" label="Run a test call" />
            </div>
            <div className="flex justify-between">
              <Button variant="ghost" onClick={() => go(2)}>
                <ArrowLeft /> Back
              </Button>
              <Button disabled={pending} onClick={finish}>
                {pending && <Loader2 className="animate-spin" />} Finish setup <Check />
              </Button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
