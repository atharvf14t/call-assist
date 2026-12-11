import Link from 'next/link';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import type { Call, Lead } from '@estate/shared';
import { titleCase } from '@/lib/format';

export function ScoreBadge({ score }: { score: Lead['score'] }) {
  if (!score) return <Badge variant="outline">Unscored</Badge>;
  return (
    <Badge variant={score}>{score === 'hot' ? '🔥 Hot' : score === 'warm' ? 'Warm' : 'Cold'}</Badge>
  );
}

export function OutcomeBadge({ outcome }: { outcome: Call['outcome'] }) {
  if (!outcome) return <Badge variant="outline">In progress</Badge>;
  const v =
    outcome === 'showing_booked'
      ? 'success'
      : outcome === 'callback_needed'
        ? 'warm'
        : outcome === 'abandoned'
          ? 'default'
          : outcome === 'transferred'
            ? 'cold'
            : 'accent';
  return <Badge variant={v as 'success'}>{titleCase(outcome)}</Badge>;
}

export function StageBadge({ stage }: { stage: string }) {
  return <Badge variant="outline">{titleCase(stage)}</Badge>;
}

export function Stat({
  label,
  value,
  sub,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  icon,
  tone = 'default',
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon: React.ReactNode;
  tone?: 'default' | 'accent';
}) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-lg">
      <div className="flex items-start justify-between">
        <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
        <span
          className={cn(
            'grid size-8 place-items-center rounded-lg [&_svg]:size-4',
            tone === 'accent'
              ? 'bg-accent text-accent-foreground'
              : 'bg-secondary text-secondary-foreground',
          )}
        >
          {icon}
        </span>
      </div>
      <p className="mt-3 text-3xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function LinkRow({
  href,
  children,
  className,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'flex items-center gap-3 rounded-lg px-2 py-2.5 transition hover:bg-secondary/70',
        className,
      )}
    >
      {children}
    </Link>
  );
}
