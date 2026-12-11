import {
  LIMIT_LABELS,
  type LimitKey,
  PROJECT_FILE_PATH,
  type ProjectConfigView,
} from "@shared/config";
import { describeRule, formatLimit } from "@shared/config-display";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { readAgain } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import type { GuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { InlineCode } from "@/ui/inline-code";
import { ConfigReviewCard } from "./ConfigReviewCard";

const FILE_STATE: Record<ProjectConfigView["file"]["state"], string> = {
  missing: "No project file",
  approved: "Approved",
  pending: "Review needed",
  dismissed: "Changes rejected",
  invalid: "Cannot use this file",
  deleted: "File deleted",
};

export function ProjectFileSection({
  config,
  onRefresh,
  actionGuard: guard,
}: {
  config: ProjectConfigView;
  onRefresh: () => void;
  actionGuard: GuardedAction;
}) {
  const section = useRef<HTMLElement>(null);
  useKeepFocus(section);
  const client = useQueryClient();
  const [failure, setFailure] = useState<Failure | null>(null);
  const save = () =>
    guard.run(
      async () => {
        setFailure(null);
        try {
          await api.config.saveToRepository(config.projectId, config.revision);
          toast.success("Saved to repository");
        } finally {
          await readAgain(client, { queryKey: ["project-config", config.projectId] });
        }
      },
      (error) => setFailure(describeFailure(error)),
    );
  const entries: { label: string; value: string }[] = [];
  const file = config.stored;
  if (file.setupCommand) entries.push({ label: "Setup command", value: file.setupCommand });
  if (file.checkCommand) entries.push({ label: "Check command", value: file.checkCommand });
  if (file.copyFiles?.length)
    entries.push({ label: "Copy files", value: file.copyFiles.join(", ") });
  if (file.branchTemplate) entries.push({ label: "Branch names", value: file.branchTemplate });
  if (file.defaultAgent) entries.push({ label: "Default agent", value: file.defaultAgent });
  if (file.instructions) entries.push({ label: "Instructions", value: file.instructions });
  for (const [key, value] of Object.entries(file.limits ?? {}))
    entries.push({
      label: LIMIT_LABELS[key as LimitKey],
      value: formatLimit(key as LimitKey, value),
    });
  for (const [index, rule] of (file.rules ?? []).entries())
    entries.push({ label: `Rule ${index + 1}`, value: describeRule(rule) });
  return (
    <section ref={section} aria-labelledby="project-file-title" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="project-file-title" className="text-title-sm">
          Project file
        </h2>
        <Hint label="About the project file">
          An approved project file is the source for this project's settings. Changes from agents or
          a pull wait for your review; the approved version stays in use.
        </Hint>
        <Badge>{FILE_STATE[config.file.state]}</Badge>
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <code className="min-w-0 break-all font-mono text-mono">{PROJECT_FILE_PATH}</code>
        <CopyButton text={config.file.path} label="Copy project file path" />
      </div>
      <p className="text-ui text-muted-foreground">
        {config.source === "file"
          ? "Using the approved project file"
          : "Using settings saved on this computer"}
      </p>
      {entries.length > 0 ? (
        <details className="text-ui">
          <summary className="w-fit cursor-pointer rounded-sm">Settings in use</summary>
          <dl className="mt-2 divide-y divide-border">
            {entries.map(({ label, value }) => (
              <div key={label} className="grid gap-1 py-2">
                <dt className="text-meta text-muted-foreground">{label}</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <InlineCode text={value} />
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : (
        <p className="text-ui text-muted-foreground">Using default settings.</p>
      )}
      {config.review && (
        <div data-focus-row={`config-review-${config.projectId}`}>
          <ConfigReviewCard review={config.review} actionGuard={guard} />
        </div>
      )}
      {failure && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={failure} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {(config.file.state === "missing" || config.file.state === "deleted") && (
          <Button variant="outline" disabled={guard.busy} onClick={() => void save()}>
            {guard.busy ? "Saving…" : "Save to repository"}
          </Button>
        )}
        <Button variant="ghost" onClick={onRefresh}>
          Read file again
        </Button>
      </div>
    </section>
  );
}
