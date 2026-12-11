'use client';
import * as React from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { BedDouble, Bath, Home, LayoutGrid, Maximize, Table2 } from 'lucide-react';
import type { Listing } from '@estate/shared';
import { Badge, Switch } from '@/components/ui/all';
import { cn } from '@/lib/utils';
import { money, titleCase } from '@/lib/format';
import { setListingStatusAction } from '@/app/actions';

type Row = Omit<Listing, 'embedding'>;

function StatusToggle({ l, onChange }: { l: Row; onChange: (s: Row['status']) => void }) {
  const [pending, start] = React.useTransition();
  const active = l.status === 'active';
  return (
    <label
      className="flex items-center gap-2 text-xs text-muted-foreground"
      onClick={(e) => e.stopPropagation()}
    >
      <Switch
        checked={active}
        disabled={pending}
        aria-label={`${l.address} active`}
        onCheckedChange={(v) => {
          const next = v ? 'active' : 'pending';
          const prev = l.status;
          onChange(next);
          start(async () => {
            const r = await setListingStatusAction(l.id, next);
            if (!r.ok) {
              onChange(prev);
              toast.error(r.error ?? 'Failed');
            }
          });
        }}
      />
      {active ? 'Active' : titleCase(l.status)}
    </label>
  );
}

const statusVariant = (s: string) => (s === 'active' ? 'success' : s === 'sold' ? 'cold' : 'warm');

export function ListingsView({ listings }: { listings: Row[] }) {
  const [rows, setRows] = React.useState(listings);
  const [view, setView] = React.useState<'grid' | 'table'>('grid');
  const [filter, setFilter] = React.useState<'all' | Row['status']>('all');
  React.useEffect(() => setRows(listings), [listings]);
  const shown = rows.filter((l) => filter === 'all' || l.status === filter);
  const upd = (id: string) => (status: Row['status']) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, status } : r)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-secondary p-1">
          {(['all', 'active', 'pending', 'sold'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium capitalize transition',
                filter === f ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {f}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-lg bg-secondary p-1">
          <button
            aria-label="Grid view"
            onClick={() => setView('grid')}
            className={cn(
              'rounded-md p-1.5',
              view === 'grid' ? 'bg-card shadow-sm' : 'text-muted-foreground',
            )}
          >
            <LayoutGrid className="size-4" />
          </button>
          <button
            aria-label="Table view"
            onClick={() => setView('table')}
            className={cn(
              'rounded-md p-1.5',
              view === 'table' ? 'bg-card shadow-sm' : 'text-muted-foreground',
            )}
          >
            <Table2 className="size-4" />
          </button>
        </div>
      </div>

      {shown.length === 0 && (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          No {filter === 'all' ? '' : filter} listings.
        </p>
      )}

      {view === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((l) => (
            <div
              key={l.id}
              className="group overflow-hidden rounded-2xl border bg-card shadow-card transition hover:-translate-y-0.5 hover:shadow-lg"
            >
              <Link href={`/listings/${l.id}`} className="block">
                <div className="relative aspect-[16/10] overflow-hidden bg-secondary">
                  {l.photos[0] ? (
                    <img
                      src={l.photos[0]}
                      alt={l.address}
                      loading="lazy"
                      className="size-full object-cover transition duration-500 group-hover:scale-105"
                    />
                  ) : (
                    <div className="grid size-full place-items-center text-muted-foreground">
                      <Home className="size-8" />
                    </div>
                  )}
                  <Badge
                    variant={statusVariant(l.status) as 'success'}
                    className="absolute left-3 top-3 capitalize"
                  >
                    {l.status}
                  </Badge>
                  {l.listing_type === 'rent' && (
                    <Badge variant="outline" className="absolute right-3 top-3 bg-card/90">
                      For rent
                    </Badge>
                  )}
                </div>
                <div className="p-4 pb-2">
                  <p className="text-xl font-semibold tracking-tight">
                    {money(l.price, l.listing_type === 'rent')}
                  </p>
                  <p className="mt-0.5 truncate text-sm font-medium">{l.address}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {[l.neighborhood, l.city].filter(Boolean).join(', ')}
                  </p>
                  <div className="mt-3 flex items-center gap-4 text-xs text-muted-foreground">
                    {l.beds != null && (
                      <span className="inline-flex items-center gap-1">
                        <BedDouble className="size-3.5" />
                        {l.beds} bd
                      </span>
                    )}
                    {l.baths != null && (
                      <span className="inline-flex items-center gap-1">
                        <Bath className="size-3.5" />
                        {l.baths} ba
                      </span>
                    )}
                    {l.sqft != null && (
                      <span className="inline-flex items-center gap-1">
                        <Maximize className="size-3.5" />
                        {l.sqft.toLocaleString()} sf
                      </span>
                    )}
                  </div>
                </div>
              </Link>
              <div className="border-t px-4 py-2.5">
                <StatusToggle l={l} onChange={upd(l.id)} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        shown.length > 0 && (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b bg-secondary/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Address</th>
                  <th className="px-4 py-3 font-medium">Price</th>
                  <th className="px-4 py-3 font-medium">Bd/Ba</th>
                  <th className="px-4 py-3 font-medium">Sqft</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {shown.map((l) => (
                  <tr key={l.id} className="hover:bg-secondary/40">
                    <td className="px-4 py-3">
                      <Link href={`/listings/${l.id}`} className="font-medium hover:text-accent">
                        {l.address}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{l.neighborhood}</span>
                    </td>
                    <td className="px-4 py-3">{money(l.price, l.listing_type === 'rent')}</td>
                    <td className="px-4 py-3">
                      {l.beds ?? '–'} / {l.baths ?? '–'}
                    </td>
                    <td className="px-4 py-3">{l.sqft?.toLocaleString() ?? '–'}</td>
                    <td className="px-4 py-3 text-muted-foreground">{l.property_type}</td>
                    <td className="px-4 py-3">
                      <StatusToggle l={l} onChange={upd(l.id)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
}
