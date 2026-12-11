import { getContext } from '@/lib/context';
import { getEnv } from '@/lib/env';
import { PageHeader } from '@/components/ui/all';
import { SimulatorTabs } from './simulator-tabs';
import { SimulateButton } from '@/components/app/simulate-button';

export const metadata = { title: 'Simulator' };

export default async function SimulatorPage() {
  const ctx = await getContext();
  return (
    <>
      <PageHeader
        title="Simulator"
        description="Try your assistant without a phone call. Same prompt, same tools. Talk to it or type."
        actions={<SimulateButton label="Simulate incoming call" />}
      />
      <SimulatorTabs
        mock={ctx.app.llm.mock}
        orgName={ctx.org.name}
        voiceAvailable={Boolean(getEnv().OPENAI_API_KEY)}
      />
    </>
  );
}
