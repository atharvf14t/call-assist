import { getContext } from '@/lib/context';
import { PageHeader } from '@/components/ui/all';
import { SimulatorChat } from './simulator-chat';
import { SimulateButton } from '@/components/app/simulate-button';

export const metadata = { title: 'Simulator' };

export default async function SimulatorPage() {
  const ctx = await getContext();
  return (
    <>
      <PageHeader
        title="Simulator"
        description="Try your assistant without a phone call. Same prompt, same tools."
        actions={<SimulateButton label="Simulate incoming call" />}
      />
      <SimulatorChat mock={ctx.app.llm.mock} orgName={ctx.org.name} />
    </>
  );
}
