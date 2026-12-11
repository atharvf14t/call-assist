import { notFound } from 'next/navigation';
import { repo } from '@estate/shared';
import { getContext } from '@/lib/context';
import { PageHeader } from '@/components/ui/all';
import { AssistantForm } from './assistant-form';

export const metadata = { title: 'Assistant settings' };

export default async function AssistantPage() {
  const ctx = await getContext();
  const cfg = await repo.config(ctx.store, ctx.org.id);
  if (!cfg) notFound();
  return (
    <>
      <PageHeader
        title="Assistant settings"
        description="Everything your receptionist says and does. Changes apply to the next call."
      />
      <AssistantForm
        cfg={cfg}
        hours={ctx.org.business_hours}
        canEdit={ctx.role !== 'member'}
        tz={ctx.org.timezone}
      />
    </>
  );
}
