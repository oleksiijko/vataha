import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** A flow run on the canvas. Placeholder until the feature lands. */
export function FlowRunPage() {
  return (
    <>
      <PageHeader title="Flow run" />
      <EmptyState headline="Nothing has run yet" />
    </>
  );
}
