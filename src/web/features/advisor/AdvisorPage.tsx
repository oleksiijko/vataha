import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Advisor: tips on how the crew works. Placeholder until the feature lands. */
export function AdvisorPage() {
  return (
    <>
      <PageHeader title="Advisor" />
      <EmptyState headline="No tips yet" />
    </>
  );
}
