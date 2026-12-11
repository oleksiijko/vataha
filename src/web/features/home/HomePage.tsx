import { useState } from "react";
import { useSearchParams } from "react-router";
import { VatahaMark } from "@/ui/identity";
import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";
import { Textarea } from "@/ui/textarea";

/** Home: the setup chat. Placeholder until the feature lands. */
export function HomePage() {
  const [search] = useSearchParams();
  const [draft, setDraft] = useState(search.get("prompt") ?? "");
  return (
    <>
      <PageHeader title="Home" />
      <EmptyState
        visual={<VatahaMark className="mb-2 size-12 text-foreground" />}
        headline="What should the crew do?"
      />
      {search.has("prompt") && (
        <div className="mx-auto mb-6 grid w-full max-w-[720px] gap-2 px-4">
          <label htmlFor="setup-draft" className="font-medium text-ui">
            Describe the flow
          </label>
          <Textarea
            id="setup-draft"
            aria-label="Message the setup chat"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={4}
          />
          <span className="text-meta text-muted-foreground">The setup chat is not built yet.</span>
        </div>
      )}
    </>
  );
}
