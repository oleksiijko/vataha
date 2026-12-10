import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Flows: reusable multi-agent plans. Placeholder until the feature lands. */
export function FlowsPage() {
  return (
    <>
      <PageHeader title="Flows" />
      <EmptyState headline="No flows yet" />
    </>
  );
}
