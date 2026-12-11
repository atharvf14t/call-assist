import { Skeleton } from '@/components/ui/all';

export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-9 w-48" />
      <Skeleton className="h-[560px] w-full" />
    </div>
  );
}
