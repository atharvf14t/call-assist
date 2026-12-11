'use client';
import * as React from 'react';
import { Keyboard, Mic } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SimulatorChat } from './simulator-chat';
import { VoiceDemo } from './voice-demo';

export function SimulatorTabs({
  mock,
  orgName,
  voiceAvailable,
}: {
  mock: boolean;
  orgName: string;
  voiceAvailable: boolean;
}) {
  const [tab, setTab] = React.useState<'voice' | 'text'>(voiceAvailable ? 'voice' : 'text');
  const tabs = [
    { id: 'voice', label: 'Talk (voice)', icon: Mic },
    { id: 'text', label: 'Type (text)', icon: Keyboard },
  ] as const;
  return (
    <div className="space-y-4">
      <div role="tablist" className="inline-flex gap-1 rounded-xl border bg-secondary/50 p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition',
              tab === t.id
                ? 'bg-background shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <t.icon className="size-4" /> {t.label}
          </button>
        ))}
      </div>
      {tab === 'voice' ? (
        <VoiceDemo available={voiceAvailable} orgName={orgName} />
      ) : (
        <SimulatorChat mock={mock} orgName={orgName} />
      )}
    </div>
  );
}
