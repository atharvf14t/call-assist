import Link from 'next/link';
import { Home, Plus } from 'lucide-react';
import { getContext } from '@/lib/context';
import { Button } from '@/components/ui/button';
import { EmptyState, PageHeader } from '@/components/ui/all';
import { ListingsView } from './listings-view';
import { CsvImport } from './csv-import';

export const metadata = { title: 'Listings' };

export default async function ListingsPage() {
  const ctx = await getContext();
  const all = await ctx.store.select('listings', {
    where: { organization_id: ctx.org.id },
    orderBy: ['created_at', 'desc'],
  });
  const listings = all.map(({ embedding: _e, ...rest }) => rest);
  return (
    <>
      <PageHeader
        title="Listings"
        description="Your assistant answers property questions only from what is here."
        actions={
          <>
            <CsvImport />
            <Button asChild>
              <Link href="/listings/new">
                <Plus /> Add listing
              </Link>
            </Button>
          </>
        }
      />
      {listings.length === 0 ? (
        <EmptyState
          icon={<Home />}
          title="No listings yet"
          body="Add your first listing or import a CSV so the assistant can answer questions and book showings."
          action={
            <Button asChild variant="accent">
              <Link href="/listings/new">Add a listing</Link>
            </Button>
          }
        />
      ) : (
        <ListingsView listings={listings} />
      )}
    </>
  );
}
