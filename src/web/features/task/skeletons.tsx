// Loading states, in their own module so the route can show one while the page's code loads.
import { Skeleton } from "@/ui/skeleton";

export function TaskSkeleton() {
  return (
    <div role="status" aria-label="Loading the task" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-16 items-center gap-3 border-b border-border px-4">
        <Skeleton className="size-8" />
        <div className="flex flex-1 flex-col gap-1.5">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-1/5" />
        </div>
        <Skeleton className="h-8 w-24" />
      </div>
      <ConversationSkeleton />
    </div>
  );
}

export function ConversationSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading the conversation"
      className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6"
    >
      <Skeleton className="ml-auto h-10 w-2/5 rounded-xl" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-2/3" />
      </div>
      <Skeleton className="h-6 w-1/3" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    </div>
  );
}
