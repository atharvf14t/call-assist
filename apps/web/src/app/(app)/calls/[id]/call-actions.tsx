'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ListTodo, ShieldAlert, UserPen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogClose, Field, Input } from '@/components/ui/all';
import { createTaskAction, markCallSpamAction } from '@/app/actions';

export function CallActions({
  callId,
  leadId,
  leadName,
  isSpam,
}: {
  callId: string;
  leadId: string | null;
  leadName: string | null;
  isSpam: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState(`Follow up with ${leadName ?? 'caller'}`);
  const [due, setDue] = React.useState('');
  const [pending, start] = React.useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        setOpen(false);
        router.refresh();
      } else toast.error(r.error ?? 'Something went wrong');
    });
  return (
    <div className="flex flex-wrap gap-2">
      <Dialog open={open} onOpenChange={setOpen}>
        <Button onClick={() => setOpen(true)} variant="accent">
          <ListTodo /> Create follow-up task
        </Button>
        <DialogContent
          title="Create follow-up task"
          description="Shows up on the lead and in your task list."
        >
          <div className="space-y-3">
            <Field label="Task">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label="Due (optional)">
              <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2 pt-1">
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button
                disabled={pending || !title.trim()}
                onClick={() =>
                  run(
                    () =>
                      createTaskAction(
                        leadId,
                        title.trim(),
                        due ? new Date(due).toISOString() : undefined,
                      ),
                    'Task created',
                  )
                }
              >
                Create task
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {leadId && (
        <Button asChild variant="outline">
          <Link href={`/leads/${leadId}`}>
            <UserPen /> Edit lead
          </Link>
        </Button>
      )}
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          run(
            () => markCallSpamAction(callId, !isSpam),
            isSpam ? 'Unmarked as spam' : 'Marked as spam',
          )
        }
      >
        <ShieldAlert /> {isSpam ? 'Not spam' : 'Mark as spam'}
      </Button>
    </div>
  );
}
