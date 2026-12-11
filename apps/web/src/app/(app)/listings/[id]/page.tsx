import { notFound } from 'next/navigation';
import { repo } from '@estate/shared';
import { getContext } from '@/lib/context';
import { PageHeader } from '@/components/ui/all';
import { ListingForm } from '../listing-form';

export const metadata = { title: 'Edit listing' };

export default async function EditListing({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();
  const l = await repo.listing(ctx.store, ctx.org.id, id);
  if (!l) notFound();
  const { embedding: _e, ...listing } = l;
  return (
    <>
      <PageHeader title={listing.address} description="Edit details, photos and status." />
      <ListingForm listing={listing} />
    </>
  );
}
