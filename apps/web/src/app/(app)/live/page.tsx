import { Suspense } from 'react';
import { getContext } from '@/lib/context';
import { LiveCalls } from '@/components/live/live-calls';
import { PageHeader } from '@/components/ui/all';
import { SimulateButton } from '@/components/app/simulate-button';

export const metadata = { title: 'Live Calls' };

export default async function LivePage() {
  const ctx = await getContext();
  return (
    <>
      <PageHeader
        title="Live Calls"
        description="Watch your assistant work in real time, then step in whenever you want."
        actions={ctx.mode === 'mock' ? <SimulateButton /> : undefined}
      />
      <Suspense>
        <LiveCalls
          orgId={ctx.org.id}
          mode={ctx.mode}
          canTransfer={ctx.role !== 'member' || true}
          isMock={ctx.mode === 'mock'}
        />
      </Suspense>
    </>
  );
}
