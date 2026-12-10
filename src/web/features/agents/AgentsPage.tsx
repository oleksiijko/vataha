import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Agents: the crew. Placeholder until the feature lands. */
export function AgentsPage() {
  return (
    <>
      <PageHeader title="Agents" />
      <EmptyState headline="No agents yet" />
    </>
  );
}
