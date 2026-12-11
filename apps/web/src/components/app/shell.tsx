'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import {
  Bell,
  Building2,
  CalendarDays,
  ChevronsUpDown,
  FlaskConical,
  Headphones,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  PhoneCall,
  Settings,
  Sparkles,
  Users,
  X,
  Home,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ThemeToggle } from './theme';
import { logoutAction, markNotificationsReadAction, switchOrgAction } from '@/app/actions';

export interface ShellProps {
  orgs: { id: string; name: string }[];
  orgId: string;
  isAgencyAdmin: boolean;
  user: { name: string; email: string };
  mock: boolean;
  liveCount: number;
  notifications: {
    id: string;
    subject: string | null;
    body: string;
    read: boolean;
    created_at: string;
  }[];
  children: React.ReactNode;
}

const NAV = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/live', label: 'Live Calls', icon: Headphones, live: true },
  { href: '/calls', label: 'Calls', icon: PhoneCall },
  { href: '/leads', label: 'Leads', icon: Users },
  { href: '/listings', label: 'Listings', icon: Home },
  { href: '/showings', label: 'Showings', icon: CalendarDays },
  { href: '/assistant', label: 'Assistant', icon: Sparkles },
  { href: '/simulator', label: 'Simulator', icon: FlaskConical },
  { href: '/settings', label: 'Settings', icon: Settings },
];

function Brand() {
  return (
    <Link href="/dashboard" className="flex items-center gap-2.5 px-2">
      <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm">
        <PhoneCall className="size-[18px]" />
      </span>
      <span className="text-[17px] font-semibold tracking-tight">
        Estate<span className="text-accent">Line</span>
      </span>
    </Link>
  );
}

function NavList({ liveCount, onNavigate }: { liveCount: number; onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5">
      {NAV.map((n) => {
        const active = path === n.href || path.startsWith(n.href + '/');
        return (
          <Link
            key={n.href}
            href={n.href}
            onClick={onNavigate}
            className={cn(
              'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              active
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            <n.icon className="size-[18px]" />
            {n.label}
            {n.live && liveCount > 0 && (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                <span className="size-1.5 animate-pulse rounded-full bg-accent-foreground" />
                {liveCount}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

function OrgSwitcher({
  orgs,
  orgId,
  isAgencyAdmin,
}: Pick<ShellProps, 'orgs' | 'orgId' | 'isAgencyAdmin'>) {
  const [open, setOpen] = React.useState(false);
  const current = orgs.find((o) => o.id === orgId);
  return (
    <div className="relative">
      <button
        onClick={() => isAgencyAdmin && orgs.length > 1 && setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-left shadow-sm transition hover:bg-secondary/60"
        aria-haspopup="listbox"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
          <Building2 className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            {current?.name ?? 'Organization'}
          </span>
          <span className="block text-[11px] text-muted-foreground">
            {isAgencyAdmin ? 'Agency admin' : 'Workspace'}
          </span>
        </span>
        {isAgencyAdmin && orgs.length > 1 && (
          <ChevronsUpDown className="size-4 text-muted-foreground" />
        )}
      </button>
      {open && (
        <div
          className="absolute left-0 right-0 top-full z-40 mt-1 overflow-hidden rounded-xl border bg-popover p-1 shadow-xl"
          role="listbox"
        >
          {orgs.map((o) => (
            <button
              key={o.id}
              role="option"
              aria-selected={o.id === orgId}
              onClick={async () => {
                setOpen(false);
                await switchOrgAction(o.id);
                toast.success(`Switched to ${o.name}`);
                window.location.reload();
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-secondary',
                o.id === orgId && 'bg-secondary font-semibold',
              )}
            >
              <Building2 className="size-4 text-muted-foreground" />
              <span className="truncate">{o.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Notifications({ items }: { items: ShellProps['notifications'] }) {
  const [open, setOpen] = React.useState(false);
  const unread = items.filter((n) => !n.read).length;
  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Notifications"
        onClick={() => setOpen((v) => !v)}
        className="relative"
      >
        <Bell />
        {unread > 0 && (
          <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-destructive ring-2 ring-background" />
        )}
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-popover shadow-2xl">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <span className="text-sm font-semibold">Notifications</span>
            {unread > 0 && (
              <button
                className="text-xs font-medium text-accent hover:underline"
                onClick={async () => {
                  await markNotificationsReadAction();
                  setOpen(false);
                }}
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="scrollbar-thin max-h-80 overflow-y-auto">
            {items.length === 0 && (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                You&apos;re all caught up.
              </p>
            )}
            {items.map((n) => (
              <div
                key={n.id}
                className={cn('border-b px-4 py-3 last:border-0', !n.read && 'bg-accent-soft/40')}
              >
                <p className="text-sm font-medium">{n.subject}</p>
                <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{n.body}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function AppShell(props: ShellProps) {
  const [drawer, setDrawer] = React.useState(false);
  const path = usePathname();
  React.useEffect(() => setDrawer(false), [path]);
  const sidebar = (
    <div className="flex h-full flex-col gap-5 p-4">
      <Brand />
      <OrgSwitcher orgs={props.orgs} orgId={props.orgId} isAgencyAdmin={props.isAgencyAdmin} />
      <NavList liveCount={props.liveCount} onNavigate={() => setDrawer(false)} />
      <div className="mt-auto space-y-3">
        {props.mock && (
          <div className="rounded-xl border border-dashed border-accent/50 bg-accent-soft/50 p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold text-accent">
              <ListChecks className="size-3.5" /> Demo mode
            </p>
            <p className="mt-1 text-muted-foreground">
              Running on sample data. Add API keys to go live.
            </p>
          </div>
        )}
        <div className="flex items-center gap-3 rounded-xl px-2 py-1">
          <span className="grid size-9 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
            {props.user.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{props.user.name}</p>
            <p className="truncate text-xs text-muted-foreground">{props.user.email}</p>
          </div>
          <form action={logoutAction}>
            <Button variant="ghost" size="icon" aria-label="Sign out" type="submit">
              <LogOut />
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
  return (
    <div className="min-h-dvh">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r bg-card/60 backdrop-blur lg:block">
        {sidebar}
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 animate-slide-in border-r bg-card shadow-2xl">
            <button
              className="absolute right-3 top-3 rounded-md p-1 text-muted-foreground"
              onClick={() => setDrawer(false)}
              aria-label="Close menu"
            >
              <X className="size-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur lg:px-8">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setDrawer(true)}
            aria-label="Open menu"
          >
            <Menu />
          </Button>
          <div className="lg:hidden">
            <Brand />
          </div>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <Notifications items={props.notifications} />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] px-4 py-6 lg:px-8 lg:py-8">
          {props.children}
        </main>
      </div>
    </div>
  );
}
