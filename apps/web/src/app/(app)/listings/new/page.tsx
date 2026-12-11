import { PageHeader } from '@/components/ui/all';
import { ListingForm } from '../listing-form';

export const metadata = { title: 'Add listing' };

export default function NewListing() {
  return (
    <>
      <PageHeader
        title="Add listing"
        description="Saving refreshes the assistant's knowledge of this property."
      />
      <ListingForm />
    </>
  );
}
