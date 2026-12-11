'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, Plus } from 'lucide-react';
import { STAGES, type Lead, type LeadTask } from '@estate/shared/types';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/all';
import {
  createTaskAction,
  setLeadStageAction,
  toggleTaskAction,
  updateLeadAction,
} from '@/app/actions';
import { cn } from '@/lib/utils';
import { titleCase } from '@/lib/format';

export function LeadEditor({ lead }: { lead: Lead }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [f, setF] = React.useState({
    name: lead.name ?? '',
    phone: lead.phone ?? '',
    email: lead.email ?? '',
    intent: lead.intent ?? '',
    budget_min: lead.budget_min?.toString() ?? '',
    budget_max: lead.budget_max?.toString() ?? '',
    timeline: lead.timeline ?? '',
    beds_needed: lead.beds_needed?.toString() ?? '',
    financing_status: lead.financing_status ?? '',
    areas: lead.preferred_areas.join(', '),
    score: lead.score ?? '',
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const save = () =>
    start(async () => {
      const r = await updateLeadAction(lead.id, {
        name: f.name || null,
        phone: f.phone || null,
        email: f.email,
        intent: (f.intent || null) as Lead['intent'],
        budget_min: num(f.budget_min),
        budget_max: num(f.budget_max),
        timeline: f.timeline || null,
        beds_needed: num(f.beds_needed),
        financing_status: f.financing_status || null,
        score: (f.score || null) as Lead['score'],
        preferred_areas: f.areas
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      if (r.ok) {
        toast.success('Lead saved');
        router.refresh();
      } else toast.error(r.error ?? 'Could not save');
    });
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input value={f.name} onChange={set('name')} />
        </Field>
        <Field label="Phone">
          <Input value={f.phone} onChange={set('phone')} />
        </Field>
        <Field label="Email">
          <Input type="email" value={f.email} onChange={set('email')} />
        </Field>
        <Field label="Looking to">
          <Select value={f.intent} onChange={set('intent')}>
            <option value="">Unknown</option>
            <option value="buy">Buy</option>
            <option value="rent">Rent</option>
            <option value="sell">Sell</option>
            <option value="browsing">Just browsing</option>
          </Select>
        </Field>
        <Field label="Budget min ($)">
          <Input inputMode="numeric" value={f.budget_min} onChange={set('budget_min')} />
        </Field>
        <Field label="Budget max ($)">
          <Input inputMode="numeric" value={f.budget_max} onChange={set('budget_max')} />
        </Field>
        <Field label="Timeline">
          <Input value={f.timeline} onChange={set('timeline')} />
        </Field>
        <Field label="Bedrooms">
          <Input inputMode="numeric" value={f.beds_needed} onChange={set('beds_needed')} />
        </Field>
        <Field label="Financing">
          <Input
            value={f.financing_status}
            onChange={set('financing_status')}
            placeholder="Pre-approved, cash, …"
          />
        </Field>
        <Field label="Areas" hint="Comma separated">
          <Input value={f.areas} onChange={set('areas')} />
        </Field>
        <Field label="Score">
          <Select value={f.score} onChange={set('score')}>
            <option value="">Unscored</option>
            <option value="hot">Hot</option>
            <option value="warm">Warm</option>
            <option value="cold">Cold</option>
          </Select>
        </Field>
        <Field label="Pipeline stage">
          <Select
            value={lead.stage}
            onChange={(e) =>
              start(async () => {
                const r = await setLeadStageAction(lead.id, e.target.value as Lead['stage']);
                if (r.ok) {
                  toast.success('Stage updated');
                  router.refresh();
                } else toast.error(r.error ?? 'Failed');
              })
            }
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {titleCase(s)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Button onClick={save} disabled={pending}>
        Save changes
      </Button>
    </div>
  );
}

export function NotesEditor({ leadId, notes }: { leadId: string; notes: string | null }) {
  const router = useRouter();
  const [v, setV] = React.useState(notes ?? '');
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-2">
      <Textarea
        rows={5}
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder="Private notes about this lead…"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={pending || v === (notes ?? '')}
        onClick={() =>
          start(async () => {
            const r = await updateLeadAction(leadId, { notes: v });
            if (r.ok) {
              toast.success('Notes saved');
              router.refresh();
            } else toast.error(r.error ?? 'Failed');
          })
        }
      >
        Save notes
      </Button>
    </div>
  );
}

export function Tasks({ leadId, tasks }: { leadId: string; tasks: LeadTask[] }) {
  const router = useRouter();
  const [title, setTitle] = React.useState('');
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-3">
      <ul className="space-y-1.5">
        {tasks.length === 0 && <li className="text-sm text-muted-foreground">No tasks yet.</li>}
        {tasks.map((t) => (
          <li key={t.id}>
            <button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  await toggleTaskAction(t.id, !t.done);
                  router.refresh();
                })
              }
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-secondary"
            >
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-md border',
                  t.done && 'border-accent bg-accent text-accent-foreground',
                )}
              >
                {t.done && <Check className="size-3.5" />}
              </span>
              <span className={cn(t.done && 'text-muted-foreground line-through')}>{t.title}</span>
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          start(async () => {
            const r = await createTaskAction(leadId, title.trim());
            if (r.ok) {
              setTitle('');
              router.refresh();
            } else toast.error(r.error ?? 'Failed');
          });
        }}
      >
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add a follow-up task"
        />
        <Button
          type="submit"
          variant="outline"
          size="icon"
          disabled={pending}
          aria-label="Add task"
        >
          <Plus />
        </Button>
      </form>
    </div>
  );
}
