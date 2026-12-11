'use client';
import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Input, Select } from '@/components/ui/all';
import { Button } from '@/components/ui/button';

/** URL-driven filters so the server component can query and the view is shareable. */
export function CallFilters() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = React.useState(sp.get('q') ?? '');
  const [pending, start] = React.useTransition();
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(sp.toString());
    if (v) next.set(k, v);
    else next.delete(k);
    start(() => router.replace(`${path}?${next.toString()}`));
  };
  React.useEffect(() => {
    const t = setTimeout(() => {
      if ((sp.get('q') ?? '') !== q) set('q', q);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const active = ['q', 'outcome', 'score', 'range'].some((k) => sp.get(k));
  return (
    <div className="flex flex-wrap items-center gap-2" aria-busy={pending}>
      <div className="relative min-w-[220px] flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-9"
          placeholder="Search name, number, transcript…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search calls"
        />
      </div>
      <Select
        className="w-auto"
        value={sp.get('outcome') ?? ''}
        onChange={(e) => set('outcome', e.target.value)}
        aria-label="Outcome"
      >
        <option value="">All outcomes</option>
        <option value="showing_booked">Showing booked</option>
        <option value="info_provided">Info provided</option>
        <option value="callback_needed">Callback needed</option>
        <option value="transferred">Transferred</option>
        <option value="voicemail">Voicemail</option>
        <option value="abandoned">Abandoned</option>
        <option value="spam">Spam</option>
      </Select>
      <Select
        className="w-auto"
        value={sp.get('score') ?? ''}
        onChange={(e) => set('score', e.target.value)}
        aria-label="Lead score"
      >
        <option value="">Any score</option>
        <option value="hot">Hot</option>
        <option value="warm">Warm</option>
        <option value="cold">Cold</option>
      </Select>
      <Select
        className="w-auto"
        value={sp.get('range') ?? ''}
        onChange={(e) => set('range', e.target.value)}
        aria-label="Date range"
      >
        <option value="">All time</option>
        <option value="1">Today</option>
        <option value="7">Last 7 days</option>
        <option value="30">Last 30 days</option>
        <option value="after_hours">After hours</option>
      </Select>
      {active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setQ('');
            start(() => router.replace(path));
          }}
        >
          <X /> Clear
        </Button>
      )}
    </div>
  );
}
