import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** Settings: theme, engines, projects, connections. Placeholder until the feature lands. */
export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <EmptyState headline="Nothing to set yet" />
    </>
  );
}
