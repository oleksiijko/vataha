import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Inbox: everything that needs the user. Placeholder until the feature lands. */
export function InboxPage() {
  return (
    <>
      <PageHeader title="Inbox" />
      <EmptyState headline="Nothing needs you." />
    </>
  );
}
