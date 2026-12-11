'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, PhoneForwarded } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';

export function SimulateButton({
  variant = 'default',
  label = 'Simulate incoming call',
}: {
  variant?: ButtonProps['variant'];
  label?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      variant={variant}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await fetch('/api/simulate-call', { method: 'POST' });
          const json = (await res.json()) as { callId?: string; error?: string };
          if (!res.ok || !json.callId)
            throw new Error(json.error ?? 'Could not start the simulated call');
          toast.success('Incoming call! Opening Live Calls…');
          router.push(`/live?call=${json.callId}`);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Failed');
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="animate-spin" /> : <PhoneForwarded />}
      {label}
    </Button>
  );
}
