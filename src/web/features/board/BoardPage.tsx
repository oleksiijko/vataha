import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Board: tasks by status. Placeholder until the feature lands. */
export function BoardPage() {
  return (
    <>
      <PageHeader title="Board" />
      <EmptyState headline="No tasks yet" />
    </>
  );
}
