import {
  type Assembly,
  type FinishAssembly,
  type FinishPreview,
  finishAssemblySchema,
} from "@shared/contracts";
import { PULL_REQUEST_BODY_MAX, TITLE_MAX } from "@shared/limits";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Callout } from "@/features/settings/parts";
import { ApiError, api } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { InlineCode } from "@/ui/inline-code";
import { Input } from "@/ui/input";
import { ListSkeleton } from "@/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { Textarea } from "@/ui/textarea";

export function FinishDialog({
  assembly,
  open,
  onOpenChange,
}: {
  assembly: Assembly;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const busy = useRef(false);
  const [reviewed, setReviewed] = useState<{
    preview: FinishPreview;
    expectedTip: string;
    revision: number;
    baseBranch: string;
    integrationBranch: string;
  } | null>(null);
  const [confirming, setConfirming] = useState<typeof reviewed>(null);
  const mutation = useMutation({
    mutationKey: ["finish-assembly", assembly.taskId],
    mutationFn: (body: FinishAssembly) => api.assemblies.finish(assembly.taskId, body),
    onError: (error) => reloadAfterConflict(error, queryClient, {}),
    onSuccess: (result) => {
      if ("taskId" in result) applyLocally({ t: "assembly.updated", assembly: result });
      else applyLocally({ t: "task.updated", task: result });
      void queryClient.invalidateQueries({ queryKey: STATE_KEY });
      toast("Integration finished");
      setConfirming(null);
      onOpenChange(false);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const preview = useQuery({
    queryKey: ["assembly-finish", assembly.taskId, assembly.revision],
    queryFn: async ({ signal }) => ({
      preview: await api.assemblies.previewFinish(assembly.taskId, signal),
      expectedTip: assembly.verifiedTip,
      revision: assembly.revision,
      baseBranch: assembly.baseBranch,
      integrationBranch: assembly.integrationBranch,
    }),
    enabled: open && !mutation.isPending,
    staleTime: 0,
  });
  if (preview.data && preview.data !== reviewed && !mutation.isPending) setReviewed(preview.data);
  const refreshing =
    preview.isFetching || Boolean(preview.error) || reviewed?.revision !== assembly.revision;
  const confirmationChanged =
    confirming !== null &&
    (confirming.revision !== assembly.revision || confirming.expectedTip !== assembly.verifiedTip);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy.current) onOpenChange(value);
      }}
    >
      <DialogContent
        className="max-h-[90dvh] max-w-xl overflow-y-auto"
        onOpenAutoFocus={(event) => {
          // The preview loads asynchronously; announce the dialog before its actions arrive.
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Finish integration</DialogTitle>
          <DialogDescription>Choose where the combined work goes.</DialogDescription>
        </DialogHeader>
        {!reviewed && preview.isPending && <ListSkeleton rows={4} />}
        {preview.isFetching && reviewed && (
          <p role="status" className="text-meta text-muted-foreground">
            Reading the finish preview…
          </p>
        )}
        {preview.error && (
          <div role="alert" className="grid gap-3 text-ui">
            <FailureMessage failure={describeFailure(preview.error)} />
            <Button
              variant="outline"
              className="w-fit"
              disabled={mutation.isPending}
              onClick={() => void preview.refetch()}
            >
              Read the preview again
            </Button>
          </div>
        )}
        {reviewed && (
          <FinishOptions
            assembly={assembly}
            preview={reviewed.preview}
            refreshing={refreshing}
            saving={mutation.isPending}
            expectedTip={reviewed.expectedTip}
            onMerge={() => setConfirming(reviewed)}
            onSubmit={(body) => {
              if (busy.current || refreshing) return;
              busy.current = true;
              mutation.mutate(body);
            }}
          />
        )}
        {mutation.error && !confirming && (
          <div role="alert" className="text-ui text-danger-foreground">
            <FailureMessage failure={describeFailure(mutation.error)} />
          </div>
        )}
      </DialogContent>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={`Merge into ${confirming?.baseBranch ?? assembly.baseBranch}?`}
        confirmLabel="Merge locally"
        disabled={
          confirmationChanged ||
          refreshing ||
          Boolean(reviewed?.preview.merge.blocked) ||
          mutation.isPending
        }
        onConfirm={async () => {
          if (busy.current) return;
          if (!confirming || confirmationChanged || refreshing)
            throw new ApiError(409, "The integration changed. Read the finish preview again.");
          if (reviewed?.preview.merge.blocked)
            throw new ApiError(409, reviewed.preview.merge.blocked);
          busy.current = true;
          await mutation.mutateAsync({ way: "merge", expectedTip: confirming.expectedTip });
        }}
      >
        <p>
          Merge {confirming?.preview.commits}{" "}
          {confirming?.preview.commits === 1 ? "commit" : "commits"} from{" "}
          <code className="font-mono break-all">{confirming?.integrationBranch}</code> into{" "}
          <code className="font-mono break-all">{confirming?.baseBranch}</code> in the project's
          folder.
        </p>
        {reviewed?.preview.merge.blocked && (
          <Callout tone="warning">
            <InlineCode text={reviewed.preview.merge.blocked} copy />
          </Callout>
        )}
        {confirmationChanged && (
          <p role="alert">
            The integration changed. Close this confirmation and review Finish again.
          </p>
        )}
        {refreshing && !confirmationChanged && !reviewed?.preview.merge.blocked && (
          <p>Read the finish preview before confirming.</p>
        )}
      </ConfirmDialog>
    </Dialog>
  );
}

function FinishOptions({
  assembly,
  preview,
  refreshing,
  saving,
  expectedTip,
  onMerge,
  onSubmit,
}: {
  assembly: Assembly;
  preview: FinishPreview;
  refreshing: boolean;
  saving: boolean;
  expectedTip: string;
  onMerge: () => void;
  onSubmit: (body: FinishAssembly) => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(preview.pullRequest.title);
  const [body, setBody] = useState(preview.pullRequest.body);
  const [invalid, setInvalid] = useState<Failure | null>(null);
  return (
    <>
      <p className="text-ui">
        {preview.commits} {preview.commits === 1 ? "commit" : "commits"} on{" "}
        <code className="font-mono text-mono break-all">{assembly.integrationBranch}</code>
      </p>
      <Tabs defaultValue="merge">
        <TabsList aria-label="Finish method">
          <TabsTrigger value="merge">Local merge</TabsTrigger>
          <TabsTrigger value="pull_request">Pull request</TabsTrigger>
        </TabsList>
        <TabsContent value="merge" className="grid gap-4">
          {preview.merge.blocked && (
            <Callout tone="warning">
              <InlineCode text={preview.merge.blocked} copy />
            </Callout>
          )}
          <Button
            className="w-fit max-w-full h-auto min-h-8 whitespace-normal break-all"
            disabled={refreshing || preview.merge.blocked !== null || saving}
            onClick={onMerge}
          >
            Merge into {assembly.baseBranch} locally
          </Button>
        </TabsContent>
        <TabsContent value="pull_request">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (refreshing || saving || preview.pullRequest.blocked) return;
              const parsed = finishAssemblySchema.safeParse({
                way: "pull_request",
                expectedTip,
                title,
                body,
              });
              if (!parsed.success) {
                setInvalid({
                  message: parsed.error.issues[0]?.message ?? "Check the title and body.",
                  details: null,
                });
                return;
              }
              setInvalid(null);
              onSubmit(parsed.data);
            }}
          >
            {preview.pullRequest.blocked && (
              <Callout tone="warning">
                <InlineCode text={preview.pullRequest.blocked} copy />
              </Callout>
            )}
            <Field id={`${id}-title`} label="Title">
              <Input
                id={`${id}-title`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={TITLE_MAX}
                disabled={saving}
              />
            </Field>
            <Field id={`${id}-body`} label="Body">
              <Textarea
                id={`${id}-body`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={7}
                maxLength={PULL_REQUEST_BODY_MAX}
                disabled={saving}
              />
            </Field>
            {invalid && (
              <div role="alert">
                <FailureMessage failure={invalid} />
              </div>
            )}
            <Button
              className="w-fit"
              type="submit"
              disabled={refreshing || preview.pullRequest.blocked !== null || saving}
            >
              {saving ? "Opening…" : "Open pull request"}
            </Button>
          </form>
        </TabsContent>
      </Tabs>
    </>
  );
}
