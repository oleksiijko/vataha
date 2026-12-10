import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Rooms: where agents talk to each other. Placeholder until the feature lands. */
export function RoomsPage() {
  return (
    <>
      <PageHeader title="Rooms" />
      <EmptyState headline="No rooms yet" />
    </>
  );
}
