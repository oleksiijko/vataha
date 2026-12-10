import { VatahaMark } from "@/ui/identity";
import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Home: the setup chat. Placeholder until the feature lands. */
export function HomePage() {
  return (
    <>
      <PageHeader title="Home" />
      <EmptyState
        visual={<VatahaMark className="mb-2 size-12 text-foreground" />}
        headline="What should the crew do?"
      />
    </>
  );
}
