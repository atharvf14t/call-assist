'use client';
import Link from 'next/link';
import { LayoutGrid, Table2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export function ViewToggle({ view }: { view: 'kanban' | 'table' }) {
  const item = (v: string, label: string, Icon: typeof Table2) => (
    <Link
      href={`/leads?view=${v}`}
      replace
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition',
        view === v ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Icon className="size-4" /> {label}
    </Link>
  );
  return (
    <div className="inline-flex rounded-lg bg-secondary p-1">
      {item('kanban', 'Pipeline', LayoutGrid)}
      {item('table', 'Table', Table2)}
    </div>
  );
}
