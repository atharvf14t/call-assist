'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import type { Listing } from '@estate/shared';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Select,
  Textarea,
} from '@/components/ui/all';
import { deleteListingAction, saveListingAction } from '@/app/actions';

type L = Omit<Listing, 'embedding'>;
const s = (v: unknown) => (v == null ? '' : String(v));

export function ListingForm({ listing }: { listing?: L }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [uploading, setUploading] = React.useState(false);
  const [photos, setPhotos] = React.useState<string[]>(listing?.photos ?? []);
  const [f, setF] = React.useState({
    address: s(listing?.address),
    neighborhood: s(listing?.neighborhood),
    city: s(listing?.city),
    price: s(listing?.price),
    listing_type: listing?.listing_type ?? 'sale',
    property_type: listing?.property_type ?? 'Single family',
    beds: s(listing?.beds),
    baths: s(listing?.baths),
    sqft: s(listing?.sqft),
    lot_size: s(listing?.lot_size),
    year_built: s(listing?.year_built),
    hoa_fees: s(listing?.hoa_fees),
    parking: s(listing?.parking),
    pet_policy: s(listing?.pet_policy),
    amenities: (listing?.amenities ?? []).join(', '),
    description: s(listing?.description),
    status: listing?.status ?? 'active',
    showing_instructions: s(listing?.showing_instructions),
  });
  const set =
    (k: keyof typeof f) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setF((p) => ({ ...p, [k]: e.target.value }));

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.set('file', file);
        const res = await fetch('/api/listings/photo', { method: 'POST', body: fd });
        const j = (await res.json()) as { url?: string; error?: string };
        if (!res.ok || !j.url) throw new Error(j.error ?? 'Upload failed');
        setPhotos((p) => [...p, j.url!]);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await saveListingAction({
        id: listing?.id,
        address: f.address,
        neighborhood: f.neighborhood || null,
        city: f.city || null,
        price: Number(f.price.replace(/[^0-9.]/g, '')),
        listing_type: f.listing_type as 'sale',
        property_type: f.property_type,
        beds: f.beds === '' ? null : Number(f.beds),
        baths: f.baths === '' ? null : Number(f.baths),
        sqft: f.sqft === '' ? null : Number(f.sqft),
        lot_size: f.lot_size === '' ? null : Number(f.lot_size),
        year_built: f.year_built === '' ? null : Number(f.year_built),
        hoa_fees: f.hoa_fees === '' ? null : Number(f.hoa_fees),
        parking: f.parking || null,
        pet_policy: f.pet_policy || null,
        amenities: f.amenities
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        description: f.description || null,
        status: f.status as 'active',
        photos,
        showing_instructions: f.showing_instructions || null,
      });
      if (r.ok) {
        toast.success(
          listing ? 'Listing updated. Assistant knowledge refreshed.' : 'Listing added',
        );
        router.push('/listings');
        router.refresh();
      } else toast.error(r.error ?? 'Could not save');
    });
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Basics</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <Field label="Address" className="sm:col-span-2">
            <Input
              required
              value={f.address}
              onChange={set('address')}
              placeholder="42 Maple Street"
            />
          </Field>
          <Field label="Neighborhood">
            <Input value={f.neighborhood} onChange={set('neighborhood')} />
          </Field>
          <Field label="City">
            <Input value={f.city} onChange={set('city')} />
          </Field>
          <Field label="Price ($)">
            <Input required inputMode="numeric" value={f.price} onChange={set('price')} />
          </Field>
          <Field label="Listing type">
            <Select value={f.listing_type} onChange={set('listing_type')}>
              <option value="sale">For sale</option>
              <option value="rent">For rent (monthly)</option>
            </Select>
          </Field>
          <Field label="Property type">
            <Input required value={f.property_type} onChange={set('property_type')} />
          </Field>
          <Field label="Status">
            <Select value={f.status} onChange={set('status')}>
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="sold">Sold / rented</option>
            </Select>
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Details the assistant can answer</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <Field label="Bedrooms">
            <Input inputMode="decimal" value={f.beds} onChange={set('beds')} />
          </Field>
          <Field label="Bathrooms">
            <Input inputMode="decimal" value={f.baths} onChange={set('baths')} />
          </Field>
          <Field label="Square feet">
            <Input inputMode="numeric" value={f.sqft} onChange={set('sqft')} />
          </Field>
          <Field label="Lot size (sqft)">
            <Input inputMode="numeric" value={f.lot_size} onChange={set('lot_size')} />
          </Field>
          <Field label="Year built">
            <Input inputMode="numeric" value={f.year_built} onChange={set('year_built')} />
          </Field>
          <Field label="HOA fees ($/mo)">
            <Input inputMode="numeric" value={f.hoa_fees} onChange={set('hoa_fees')} />
          </Field>
          <Field label="Parking">
            <Input value={f.parking} onChange={set('parking')} placeholder="2-car garage" />
          </Field>
          <Field label="Pet policy">
            <Input value={f.pet_policy} onChange={set('pet_policy')} />
          </Field>
          <Field label="Amenities" hint="Comma separated">
            <Input value={f.amenities} onChange={set('amenities')} />
          </Field>
          <Field label="Description" className="sm:col-span-3">
            <Textarea rows={4} value={f.description} onChange={set('description')} />
          </Field>
          <Field
            label="Showing instructions"
            hint="Read to callers after booking, e.g. gate code or lockbox."
            className="sm:col-span-3"
          >
            <Textarea
              rows={2}
              value={f.showing_instructions}
              onChange={set('showing_instructions')}
            />
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Photos</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {photos.map((p, i) => (
              <div
                key={p.slice(-40) + i}
                className="group relative aspect-[4/3] overflow-hidden rounded-xl border bg-secondary"
              >
                <img src={p} alt="" className="size-full object-cover" />
                <button
                  type="button"
                  aria-label="Remove photo"
                  onClick={() => setPhotos((x) => x.filter((_, j) => j !== i))}
                  className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-white opacity-0 transition group-hover:opacity-100 focus:opacity-100"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ))}
            <label className="grid aspect-[4/3] cursor-pointer place-items-center rounded-xl border-2 border-dashed text-sm text-muted-foreground transition hover:border-accent hover:text-accent">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  void upload(e.target.files);
                  e.target.value = '';
                }}
              />
              <span className="flex flex-col items-center gap-1">
                {uploading ? (
                  <Loader2 className="size-5 animate-spin" />
                ) : (
                  <ImagePlus className="size-5" />
                )}
                {uploading ? 'Uploading…' : 'Add photos'}
              </span>
            </label>
          </div>
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {listing ? (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive hover:bg-destructive/10"
            disabled={pending}
            onClick={() => {
              if (confirm('Delete this listing? This cannot be undone.'))
                start(async () => {
                  const r = await deleteListingAction(listing.id);
                  if (r.ok) {
                    toast.success('Listing deleted');
                    router.push('/listings');
                    router.refresh();
                  } else toast.error(r.error ?? 'Failed');
                });
            }}
          >
            <Trash2 /> Delete
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => router.back()}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || uploading}>
            {pending && <Loader2 className="animate-spin" />} Save listing
          </Button>
        </div>
      </div>
    </form>
  );
}
