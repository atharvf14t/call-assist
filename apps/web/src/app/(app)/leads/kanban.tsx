'use client';
import * as React from 'react';
import Link from 'next/link';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { toast } from 'sonner';
import { GripVertical, Phone } from 'lucide-react';
import { STAGES, type Lead, type Stage } from '@estate/shared/types';
import { ScoreBadge } from '@/components/app/common';
import { cn } from '@/lib/utils';
import { compactMoney, fmtPhone, timeAgo, titleCase } from '@/lib/format';
import { setLeadStageAction } from '@/app/actions';

type Item = Pick<
  Lead,
  | 'id'
  | 'name'
  | 'phone'
  | 'stage'
  | 'score'
  | 'intent'
  | 'budget_max'
  | 'updated_at'
  | 'preferred_areas'
>;

function Card({ lead, overlay }: { lead: Item; overlay?: boolean }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { stage: lead.stage },
  });
  return (
    <div
      ref={overlay ? undefined : setNodeRef}
      className={cn(
        'group rounded-xl border bg-card p-3 shadow-card transition',
        isDragging && !overlay && 'opacity-30',
        overlay && 'rotate-2 shadow-xl ring-2 ring-accent/40',
      )}
    >
      <div className="flex items-start gap-2">
        <button
          {...listeners}
          {...attributes}
          aria-label={`Drag ${lead.name ?? 'lead'}`}
          className="mt-0.5 cursor-grab touch-none rounded p-0.5 text-muted-foreground hover:bg-secondary active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <Link
            href={`/leads/${lead.id}`}
            className="block truncate text-sm font-semibold hover:text-accent"
          >
            {lead.name ?? fmtPhone(lead.phone)}
          </Link>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
            <Phone className="size-3" />
            {fmtPhone(lead.phone)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <ScoreBadge score={lead.score} />
            {lead.intent && (
              <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium">
                {titleCase(lead.intent)}
              </span>
            )}
            {lead.budget_max ? (
              <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium">
                ≤ {compactMoney(lead.budget_max)}
              </span>
            ) : null}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Updated {timeAgo(lead.updated_at)}
          </p>
        </div>
      </div>
    </div>
  );
}

function Column({ stage, leads }: { stage: Stage; leads: Item[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex w-[280px] shrink-0 flex-col rounded-2xl border bg-secondary/40 p-2 transition-colors sm:w-auto sm:min-w-[240px] sm:flex-1',
        isOver && 'border-accent/60 bg-accent-soft/60',
      )}
    >
      <div className="flex items-center justify-between px-2 py-2">
        <h3 className="text-sm font-semibold">{titleCase(stage)}</h3>
        <span className="rounded-full bg-card px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
          {leads.length}
        </span>
      </div>
      <div className="scrollbar-thin flex max-h-[68vh] min-h-24 flex-col gap-2 overflow-y-auto p-1">
        {leads.map((l) => (
          <Card key={l.id} lead={l} />
        ))}
        {leads.length === 0 && (
          <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            Drop a lead here
          </p>
        )}
      </div>
    </div>
  );
}

export function Kanban({ leads: initial }: { leads: Item[] }) {
  const [leads, setLeads] = React.useState(initial);
  const [dragging, setDragging] = React.useState<Item | null>(null);
  React.useEffect(() => setLeads(initial), [initial]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
  );

  const onStart = (e: DragStartEvent) =>
    setDragging(leads.find((l) => l.id === e.active.id) ?? null);
  const onEnd = async (e: DragEndEvent) => {
    setDragging(null);
    const stage = e.over?.id as Stage | undefined;
    const lead = leads.find((l) => l.id === e.active.id);
    if (!stage || !lead || lead.stage === stage) return;
    const prev = leads;
    setLeads((ls) =>
      ls.map((l) => (l.id === lead.id ? { ...l, stage, updated_at: new Date().toISOString() } : l)),
    );
    const r = await setLeadStageAction(lead.id, stage);
    if (!r.ok) {
      setLeads(prev);
      toast.error(r.error ?? 'Could not move lead');
    } else toast.success(`Moved to ${titleCase(stage)}`);
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={onStart}
      onDragEnd={onEnd}
      onDragCancel={() => setDragging(null)}
    >
      <div className="scrollbar-thin -mx-4 flex gap-3 overflow-x-auto px-4 pb-3 sm:mx-0 sm:px-0">
        {STAGES.map((s) => (
          <Column key={s} stage={s} leads={leads.filter((l) => l.stage === s)} />
        ))}
      </div>
      <DragOverlay>{dragging ? <Card lead={dragging} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}
