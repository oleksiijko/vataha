import { useParams } from "react-router";
import { useFlow } from "@/lib/data";
import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** The flow editor. Placeholder until the feature lands. */
export function FlowPage() {
  const { flowId } = useParams();
  const flow = useFlow(flowId).data;
  return (
    <>
      <PageHeader title={flow?.name ?? "Flow"} />
      <EmptyState headline={flow ? "Add first block" : "Flow not found"} />
    </>
  );
}
