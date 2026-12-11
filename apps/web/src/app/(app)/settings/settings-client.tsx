'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  CalendarCheck,
  CheckCircle2,
  CircleDashed,
  CreditCard,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  PhoneCall,
  Plus,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import type { Organization, Role } from '@estate/shared/types';
import { Button } from '@/components/ui/button';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Progress,
  Select,
} from '@/components/ui/all';
import {
  disconnectCalendarAction,
  inviteMemberAction,
  savePhoneAction,
  setMinuteCapAction,
  switchOrgAction,
  updateOrganizationAction,
} from '@/app/actions';
import { fmtPhone } from '@/lib/format';

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
}
export interface ClientRow {
  id: string;
  name: string;
  number: string | null;
  usedMinutes: number;
  cap: number;
  percent: number;
  state: 'ok' | 'warning' | 'capped';
  calls: number;
  cost: number;
  active: boolean;
}
interface Props {
  org: Organization;
  role: Role;
  isAgencyAdmin: boolean;
  mock: boolean;
  phone: { e164: string; forward: string | null } | null;
  calendar: { email: string | null } | null;
  caps: { twilio: boolean; openai: boolean; google: boolean; resend: boolean; supabase: boolean };
  members: Member[];
  clients: ClientRow[];
  flash: string | null;
}
const TZS = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Vancouver',
  'Europe/London',
  'Europe/Dublin',
  'Australia/Sydney',
];

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        router.refresh();
      } else toast.error(r.error ?? 'Something went wrong');
    });
  return { pending, run, router };
}

function Status({ on, label, hint }: { on: boolean; label: string; hint: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
      <div className="flex items-center gap-3">
        <span className={on ? 'text-accent' : 'text-muted-foreground'}>
          {on ? <CheckCircle2 className="size-5" /> : <CircleDashed className="size-5" />}
        </span>
        <div>
          <p className="text-sm font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
      </div>
      <Badge variant={on ? 'success' : 'outline'}>{on ? 'Connected' : 'Demo mode'}</Badge>
    </div>
  );
}

export function SettingsClient({
  org,
  role,
  isAgencyAdmin,
  mock,
  phone,
  calendar,
  caps,
  members,
  clients,
  flash,
}: Props) {
  const { pending, run, router } = useRun();
  const owner = role !== 'member';
  const [f, setF] = React.useState({
    name: org.name,
    timezone: org.timezone,
    owner_phone: org.owner_phone ?? '',
    owner_email: org.owner_email ?? '',
    deal: String(org.estimated_deal_value),
    conv: String(Math.round(org.conversion_rate * 1000) / 10),
    retention: String(org.data_retention_days),
    cap_fallback: org.cap_fallback,
  });
  const [fwd, setFwd] = React.useState(phone?.forward ?? org.owner_phone ?? '');
  const [inv, setInv] = React.useState({ email: '', role: 'member' as 'owner' | 'member' });
  const [caps2, setCaps2] = React.useState<Record<string, string>>(
    Object.fromEntries(clients.map((c) => [c.id, String(c.cap)])),
  );
  const [area, setArea] = React.useState('');
  const [found, setFound] = React.useState<
    { phoneNumber: string; friendly: string; locality: string }[] | null
  >(null);
  const [searching, setSearching] = React.useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));

  React.useEffect(() => {
    if (flash === 'connected') toast.success('Google Calendar connected');
    else if (flash === 'denied') toast.error('Google access was declined.');
    else if (flash && flash !== 'connected')
      toast.error(`Calendar connection problem: ${flash.replace(/_/g, ' ')}`);
  }, [flash]);

  const searchNumbers = async () => {
    setSearching(true);
    try {
      const r = await fetch(`/api/numbers/search?areaCode=${encodeURIComponent(area)}`);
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
    run(async () => {
      const r = await fetch('/api/numbers/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: n }),
      });
      const j = await r.json();
      return r.ok ? { ok: true } : { ok: false, error: j.error };
    }, 'Number added');

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Business</CardTitle>
          <CardDescription>Used in greetings, scheduling and revenue estimates.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Business name">
              <Input disabled={!owner} value={f.name} onChange={set('name')} />
            </Field>
            <Field label="Timezone">
              <Select disabled={!owner} value={f.timezone} onChange={set('timezone')}>
                {[...new Set([f.timezone, ...TZS])].map((z) => (
                  <option key={z}>{z}</option>
                ))}
              </Select>
            </Field>
            <Field label="Your mobile (alerts and call forwarding)">
              <Input
                disabled={!owner}
                value={f.owner_phone}
                onChange={set('owner_phone')}
                placeholder="+1 512 555 0100"
              />
            </Field>
            <Field label="Your email (alerts)">
              <Input
                disabled={!owner}
                type="email"
                value={f.owner_email}
                onChange={set('owner_email')}
              />
            </Field>
            <Field label="Average deal value ($)" hint="Used for the revenue-protected estimate.">
              <Input disabled={!owner} inputMode="numeric" value={f.deal} onChange={set('deal')} />
            </Field>
            <Field
              label="Lead-to-deal conversion (%)"
              hint="Your own estimate. Shown as an estimate only."
            >
              <Input disabled={!owner} inputMode="decimal" value={f.conv} onChange={set('conv')} />
            </Field>
            <Field label="Keep call data for (days)">
              <Input
                disabled={!owner}
                inputMode="numeric"
                value={f.retention}
                onChange={set('retention')}
              />
            </Field>
            <Field label="When the monthly minute cap is reached">
              <Select disabled={!owner} value={f.cap_fallback} onChange={set('cap_fallback')}>
                <option value="forward">Forward calls to my phone</option>
                <option value="voicemail">Take a voicemail</option>
              </Select>
            </Field>
          </div>
          <Button
            disabled={!owner || pending}
            onClick={() =>
              run(
                () =>
                  updateOrganizationAction({
                    name: f.name,
                    timezone: f.timezone,
                    owner_phone: f.owner_phone,
                    owner_email: f.owner_email,
                    estimated_deal_value: Number(f.deal),
                    conversion_rate: Number(f.conv) / 100,
                    data_retention_days: Number(f.retention),
                    cap_fallback: f.cap_fallback as 'forward',
                  }),
                'Settings saved',
              )
            }
          >
            {pending && <Loader2 className="animate-spin" />} Save changes
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Phone className="size-4 text-accent" /> Phone number
          </CardTitle>
          <CardDescription>
            The number your callers dial, or forward your existing number to it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {phone ? (
            <p className="text-lg font-semibold">{fmtPhone(phone.e164)}</p>
          ) : (
            <p className="text-sm text-muted-foreground">No number yet.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field
              label="Fallback / transfer number"
              hint="Where calls go if the assistant can't answer or a caller asks for you."
            >
              <Input
                disabled={!owner}
                value={fwd}
                onChange={(e) => setFwd(e.target.value)}
                placeholder="+1 512 555 0100"
              />
            </Field>
            <Button
              disabled={!owner || pending || !fwd}
              variant="outline"
              onClick={() =>
                run(() => savePhoneAction({ forward_to_number: fwd }), 'Forwarding number saved')
              }
            >
              Save
            </Button>
          </div>
          {!phone && owner && (
            <div className="space-y-3 rounded-xl border bg-secondary/30 p-3">
              <p className="text-sm font-medium">Get a new number</p>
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
                  onClick={searchNumbers}
                >
                  {searching ? <Loader2 className="animate-spin" /> : <Search />} Search
                </Button>
              </div>
              {found?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No numbers found. Try another area code.
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                {found?.map((n) => (
                  <button
                    key={n.phoneNumber}
                    disabled={pending}
                    onClick={() => buy(n.phoneNumber)}
                    className="rounded-lg border bg-card p-3 text-left transition hover:border-accent"
                  >
                    <p className="font-semibold">{n.friendly}</p>
                    <p className="text-xs text-muted-foreground">{n.locality} · Tap to buy</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Integrations</CardTitle>
          <CardDescription>
            {mock
              ? 'Running in demo mode. Add keys in your environment to go live.'
              : 'Status of your connected services.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
            <div className="flex items-center gap-3">
              <span className={calendar ? 'text-accent' : 'text-muted-foreground'}>
                <CalendarCheck className="size-5" />
              </span>
              <div>
                <p className="text-sm font-medium">Google Calendar</p>
                <p className="text-xs text-muted-foreground">
                  {calendar
                    ? `Connected as ${calendar.email ?? 'your account'}`
                    : caps.google
                      ? 'Needed to offer real open slots and book showings.'
                      : 'Demo calendar will be used (no Google credentials configured).'}
                </p>
              </div>
            </div>
            {calendar ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!owner || pending}
                onClick={() => run(disconnectCalendarAction, 'Calendar disconnected')}
              >
                Disconnect
              </Button>
            ) : (
              <Button
                size="sm"
                variant="accent"
                disabled={!owner}
                onClick={() => router.push('/api/google/connect?next=/settings')}
              >
                Connect
              </Button>
            )}
          </div>
          <Status
            on={caps.twilio}
            label="Twilio Voice and SMS"
            hint="Phone calls and showing confirmations"
          />
          <Status
            on={caps.openai}
            label="OpenAI (GPT-Live)"
            hint="Voice, analysis and embeddings"
          />
          <Status on={caps.resend} label="Resend email" hint="Email alerts to you" />
          <Status
            on={caps.supabase}
            label="Supabase"
            hint="Database, auth, realtime and recordings"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="size-4 text-accent" /> Team
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="divide-y rounded-xl border">
            {members.map((m) => (
              <li
                key={m.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm"
              >
                <div>
                  <p className="font-medium">{m.name}</p>
                  <p className="text-xs text-muted-foreground">{m.email}</p>
                </div>
                <Badge variant="outline" className="capitalize">
                  {m.role.replace('_', ' ')}
                </Badge>
              </li>
            ))}
          </ul>
          {owner && (
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(
                  async () => {
                    const r = await inviteMemberAction(inv.email, inv.role);
                    if (r.ok) setInv({ ...inv, email: '' });
                    return r;
                  },
                  mock ? 'Invite simulated in demo mode' : 'Invitation sent',
                );
              }}
            >
              <Input
                className="min-w-[220px] flex-1"
                type="email"
                required
                placeholder="teammate@company.com"
                value={inv.email}
                onChange={(e) => setInv({ ...inv, email: e.target.value })}
                aria-label="Invite email"
              />
              <Select
                className="w-auto"
                value={inv.role}
                onChange={(e) => setInv({ ...inv, role: e.target.value as 'member' })}
              >
                <option value="member">Member</option>
                <option value="owner">Owner</option>
              </Select>
              <Button type="submit" variant="outline" disabled={pending}>
                <Plus /> Invite
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="size-4 text-accent" /> Billing
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>
            <p className="font-medium capitalize">{org.plan} plan</p>
            <p className="text-muted-foreground">
              Billing is not wired up yet. Your agency invoices you directly.
            </p>
          </div>
          <Button variant="outline" disabled>
            Manage billing
          </Button>
        </CardContent>
      </Card>

      {isAgencyAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-accent" /> Agency: clients
            </CardTitle>
            <CardDescription>
              Usage this month, minute caps and estimated cost (visible to agency admins only).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Client</th>
                    <th className="py-2 pr-3 font-medium">Calls</th>
                    <th className="py-2 pr-3 font-medium">Usage</th>
                    <th className="py-2 pr-3 font-medium">Est. cost</th>
                    <th className="py-2 pr-3 font-medium">Minute cap</th>
                    <th className="py-2 font-medium" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {clients.map((c) => (
                    <tr key={c.id} className={c.active ? 'bg-accent-soft/40' : ''}>
                      <td className="py-3 pr-3">
                        <p className="font-medium">{c.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {c.number ? fmtPhone(c.number) : 'No number'}
                        </p>
                      </td>
                      <td className="py-3 pr-3 tabular-nums">
                        <PhoneCall className="mr-1 inline size-3.5 text-muted-foreground" />
                        {c.calls}
                      </td>
                      <td className="w-48 py-3 pr-3">
                        <Progress
                          value={c.percent}
                          tone={
                            c.state === 'capped'
                              ? 'danger'
                              : c.state === 'warning'
                                ? 'warning'
                                : 'accent'
                          }
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          {c.usedMinutes} / {c.cap} min
                        </p>
                      </td>
                      <td className="py-3 pr-3 tabular-nums">${c.cost.toFixed(2)}</td>
                      <td className="py-3 pr-3">
                        <div className="flex gap-1.5">
                          <Input
                            className="h-8 w-20"
                            inputMode="numeric"
                            value={caps2[c.id] ?? ''}
                            onChange={(e) => setCaps2((p) => ({ ...p, [c.id]: e.target.value }))}
                            aria-label={`Minute cap for ${c.name}`}
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pending || caps2[c.id] === String(c.cap)}
                            onClick={() =>
                              run(
                                () => setMinuteCapAction(c.id, Number(caps2[c.id])),
                                'Cap updated',
                              )
                            }
                          >
                            Set
                          </Button>
                        </div>
                      </td>
                      <td className="py-3 text-right">
                        {c.active ? (
                          <Badge variant="success">Viewing</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              run(async () => {
                                await switchOrgAction(c.id);
                                return { ok: true };
                              }, `Switched to ${c.name}`)
                            }
                          >
                            Switch
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
      <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <Mail className="size-3.5" />
        <MessageSquare className="size-3.5" /> Alerts go to your mobile and email above.
      </p>
    </div>
  );
}
