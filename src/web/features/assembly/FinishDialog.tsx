import {
  type Assembly,
  type FinishAssembly,
  type FinishPreview,
  finishAssemblySchema,
} from "@shared/contracts";
import { ASSEMBLY_PULL_REQUEST_BODY_MAX, TITLE_MAX } from "@shared/limits";
import { keepPreviousData, useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Callout } from "@/features/settings/parts";
import { api } from "@/lib/api";
import { applyLocally, queryClient, STATE_KEY } from "@/lib/data";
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
  const saving = useIsMutating({ mutationKey: ["finish-assembly", assembly.taskId] }) > 0;
  const preview = useQuery({
    queryKey: ["assembly-finish", assembly.taskId, assembly.updatedAt],
    queryFn: ({ signal }) => api.assemblies.previewFinish(assembly.taskId, signal),
    enabled: open,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!saving) onOpenChange(value);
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
        {preview.isPending && <ListSkeleton rows={4} />}
        {preview.isFetching && preview.data && (
          <p role="status" className="text-meta text-muted-foreground">
            Reading the finish preview…
          </p>
        )}
        {preview.error && (
          <div role="alert" className="grid gap-3 text-ui">
            <FailureMessage failure={describeFailure(preview.error)} />
            <Button variant="outline" className="w-fit" onClick={() => void preview.refetch()}>
              Read the preview again
            </Button>
          </div>
        )}
        {preview.data && !preview.error && (
          <FinishOptions
            assembly={assembly}
            preview={preview.data}
            refreshing={preview.isFetching}
            onFinished={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FinishOptions({
  assembly,
  preview,
  refreshing,
  onFinished,
}: {
  assembly: Assembly;
  preview: FinishPreview;
  refreshing: boolean;
  onFinished: () => void;
}) {
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [title, setTitle] = useState(preview.pullRequest.title);
  const [body, setBody] = useState(preview.pullRequest.body);
  const [invalid, setInvalid] = useState<Failure | null>(null);
  const mutation = useMutation({
    mutationKey: ["finish-assembly", assembly.taskId],
    mutationFn: (body: FinishAssembly) => api.assemblies.finish(assembly.taskId, body),
    onSuccess: (result) => {
      if ("taskId" in result) applyLocally({ t: "assembly.updated", assembly: result });
      else applyLocally({ t: "task.updated", task: result });
      // Merge answers only the assembly; the card's new status is in the next state/frame.
      void queryClient.invalidateQueries({ queryKey: STATE_KEY });
      toast("Integration finished");
      onFinished();
    },
  });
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
            disabled={refreshing || preview.merge.blocked !== null || mutation.isPending}
            onClick={() => setConfirming(true)}
          >
            Merge into {assembly.baseBranch} locally
          </Button>
        </TabsContent>
        <TabsContent value="pull_request">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (refreshing || mutation.isPending || preview.pullRequest.blocked) return;
              const parsed = finishAssemblySchema.safeParse({ way: "pull_request", title, body });
              if (!parsed.success) {
                setInvalid({
                  message: parsed.error.issues[0]?.message ?? "Check the title and body.",
                  details: null,
                });
                return;
              }
              setInvalid(null);
              mutation.mutate(parsed.data);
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
                disabled={mutation.isPending}
              />
            </Field>
            <Field id={`${id}-body`} label="Body">
              <Textarea
                id={`${id}-body`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={7}
                maxLength={ASSEMBLY_PULL_REQUEST_BODY_MAX}
                disabled={mutation.isPending}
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
              disabled={refreshing || preview.pullRequest.blocked !== null || mutation.isPending}
            >
              {mutation.isPending ? "Opening…" : "Open pull request"}
            </Button>
          </form>
        </TabsContent>
      </Tabs>
      {mutation.error && !confirming && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(mutation.error)} />
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Merge into ${assembly.baseBranch}?`}
        confirmLabel="Merge locally"
        onConfirm={async () => {
          if (refreshing) throw new Error("The integration changed. Wait for the finish preview.");
          if (preview.merge.blocked) throw new Error(preview.merge.blocked);
          await mutation.mutateAsync({ way: "merge" });
        }}
      >
        <p>
          Merge {preview.commits} {preview.commits === 1 ? "commit" : "commits"} from{" "}
          <code className="font-mono break-all">{assembly.integrationBranch}</code> into{" "}
          <code className="font-mono break-all">{assembly.baseBranch}</code> in the project's
          folder.
        </p>
      </ConfirmDialog>
    </>
  );
}
