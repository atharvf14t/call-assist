import { Skeleton } from '@/components/ui/all';

export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-9 w-40" />
      {Array.from({ length: 3 }).map((_, i) => (
        <Skeleton key={i} className="h-52" />
      ))}
    </div>
  );
}
