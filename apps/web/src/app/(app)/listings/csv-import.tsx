'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import Papa from 'papaparse';
import { toast } from 'sonner';
import { FileUp, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, Select } from '@/components/ui/all';
import { importListingsAction, type ListingInput } from '@/app/actions';

const FIELDS: { key: string; label: string; required?: boolean; aliases: string[] }[] = [
  {
    key: 'address',
    label: 'Address',
    required: true,
    aliases: ['address', 'street', 'street address'],
  },
  { key: 'price', label: 'Price', required: true, aliases: ['price', 'list price', 'rent'] },
  { key: 'neighborhood', label: 'Neighborhood', aliases: ['neighborhood', 'area', 'subdivision'] },
  { key: 'city', label: 'City', aliases: ['city', 'town'] },
  {
    key: 'listing_type',
    label: 'Type (sale/rent)',
    aliases: ['listing type', 'listing_type', 'type', 'for'],
  },
  {
    key: 'property_type',
    label: 'Property type',
    aliases: ['property type', 'property_type', 'style', 'home type'],
  },
  { key: 'beds', label: 'Beds', aliases: ['beds', 'bedrooms', 'bd'] },
  { key: 'baths', label: 'Baths', aliases: ['baths', 'bathrooms', 'ba'] },
  { key: 'sqft', label: 'Sqft', aliases: ['sqft', 'square feet', 'sq ft', 'size'] },
  { key: 'year_built', label: 'Year built', aliases: ['year built', 'year_built', 'built'] },
  { key: 'hoa_fees', label: 'HOA fees', aliases: ['hoa', 'hoa fees', 'hoa_fees'] },
  { key: 'parking', label: 'Parking', aliases: ['parking', 'garage'] },
  { key: 'pet_policy', label: 'Pet policy', aliases: ['pet policy', 'pets', 'pet_policy'] },
  { key: 'amenities', label: 'Amenities (comma/semicolon)', aliases: ['amenities', 'features'] },
  { key: 'description', label: 'Description', aliases: ['description', 'remarks', 'notes'] },
  { key: 'status', label: 'Status', aliases: ['status'] },
  { key: 'photos', label: 'Photo URLs (comma/space)', aliases: ['photos', 'photo urls', 'images'] },
];
const SAMPLE =
  'address,price,neighborhood,city,listing_type,property_type,beds,baths,sqft,description\n"12 Elm Court",525000,"Zilker","Austin",sale,"Single family",3,2,1650,"Bright corner lot near the park."\n';

export function CsvImport() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [headers, setHeaders] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<Record<string, string>[]>([]);
  const [map, setMap] = React.useState<Record<string, string>>({});
  const [pending, start] = React.useTransition();
  const [errors, setErrors] = React.useState<{ row: number; error: string }[]>([]);

  const onFile = (file?: File) => {
    if (!file) return;
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (res) => {
        const h = res.meta.fields ?? [];
        setHeaders(h);
        setRows(res.data);
        setErrors([]);
        const auto: Record<string, string> = {};
        for (const f of FIELDS) {
          const hit = h.find((x) => f.aliases.includes(x.trim().toLowerCase()));
          if (hit) auto[f.key] = hit;
        }
        setMap(auto);
      },
      error: (e) => toast.error(e.message),
    });
  };
  const missing = FIELDS.filter((f) => f.required && !map[f.key]);
  const list = (v: string) =>
    v
      .split(/[;,|\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
  const build = (r: Record<string, string>): ListingInput => {
    const g = (k: string) => (map[k] ? (r[map[k]] ?? '').trim() : '');
    const n = (k: string) => {
      const v = g(k).replace(/[^0-9.]/g, '');
      return v === '' ? null : Number(v);
    };
    const t = g('listing_type').toLowerCase();
    const st = g('status').toLowerCase();
    return {
      address: g('address'),
      price: n('price') ?? 0,
      neighborhood: g('neighborhood') || null,
      city: g('city') || null,
      listing_type: t.startsWith('r') || t.includes('lease') ? 'rent' : 'sale',
      property_type: g('property_type') || 'Single family',
      beds: n('beds'),
      baths: n('baths'),
      sqft: n('sqft'),
      year_built: n('year_built'),
      hoa_fees: n('hoa_fees'),
      parking: g('parking') || null,
      pet_policy: g('pet_policy') || null,
      amenities: list(g('amenities')),
      description: g('description') || null,
      status:
        st.includes('sold') || st.includes('closed')
          ? 'sold'
          : st.includes('pend')
            ? 'pending'
            : 'active',
      photos: g('photos')
        .split(/[\s,]+/)
        .filter((u) => /^https?:\/\//.test(u)),
    };
  };
  const submit = () =>
    start(async () => {
      const r = await importListingsAction(rows.map(build));
      if (!r.ok) {
        toast.error(r.error ?? 'Import failed');
        return;
      }
      if (!r.data) return;
      setErrors(r.data.failed);
      if (r.data.imported)
        toast.success(`Imported ${r.data.imported} listing${r.data.imported > 1 ? 's' : ''}`);
      router.refresh();
      if (!r.data.failed.length) {
        setOpen(false);
        setRows([]);
        setHeaders([]);
      }
    });
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([SAMPLE], { type: 'text/csv' }));
    a.download = 'listings-template.csv';
    a.click();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FileUp /> Import CSV
      </Button>
      <DialogContent
        title="Import listings from CSV"
        description="Upload a spreadsheet export, then confirm how columns map to listing fields."
        className="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => onFile(e.target.files?.[0])}
              className="text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-secondary file:px-3 file:py-2 file:text-sm file:font-medium"
              aria-label="CSV file"
            />
            <button
              type="button"
              onClick={download}
              className="text-xs font-medium text-accent hover:underline"
            >
              Download template
            </button>
          </div>
          {headers.length > 0 && (
            <>
              <p className="text-sm text-muted-foreground">
                {rows.length} rows found. Map your columns:
              </p>
              <div className="scrollbar-thin grid max-h-72 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {FIELDS.map((f) => (
                  <label key={f.key} className="space-y-1 text-xs font-medium">
                    <span>
                      {f.label}
                      {f.required && <span className="text-destructive"> *</span>}
                    </span>
                    <Select
                      value={map[f.key] ?? ''}
                      onChange={(e) => setMap((m) => ({ ...m, [f.key]: e.target.value }))}
                    >
                      <option value="">— skip —</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </label>
                ))}
              </div>
              {errors.length > 0 && (
                <ul className="max-h-28 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
                  {errors.map((e) => (
                    <li key={e.row}>
                      Row {e.row}: {e.error}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="ghost">Close</Button>
            </DialogClose>
            <Button disabled={!rows.length || missing.length > 0 || pending} onClick={submit}>
              {pending && <Loader2 className="animate-spin" />} Import {rows.length || ''} listings
            </Button>
          </div>
          {missing.length > 0 && rows.length > 0 && (
            <p className="text-right text-xs text-destructive">
              Map the required columns: {missing.map((m) => m.label).join(', ')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
