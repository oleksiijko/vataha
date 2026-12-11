import type { Task } from "@shared/contracts";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Skeleton } from "@/ui/skeleton";
import { ReferenceField } from "./ReferenceField";
import { messageSendReason, useSavedMessages } from "./saved-messages";

export function SavedMessages({
  task,
  onSent,
  sendBlocked,
}: {
  task: Task;
  onSent?: () => void;
  sendBlocked?: string;
}) {
  const saved = useSavedMessages(task.id);
  const [edit, setEdit] = useState<{ id: string; text: string; revision: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const editInput = useRef<HTMLTextAreaElement>(null);
  useKeepFocus(list);
  const editId = edit?.id;
  useEffect(() => {
    if (editId) editInput.current?.focus();
  }, [editId]);
  const readOnly = task.archivedAt !== null;
  const messages = saved.data?.messages ?? [];
  const reason = edit ? "Finish editing first." : (sendBlocked ?? messageSendReason(task));
  const rowBusy = saved.busy || edit !== null;
  async function finishEdit() {
    if (!edit) return;
    if (
      await saved.write({
        ...(messages.some((message) => message.id === edit.id)
          ? { action: "edit", id: edit.id }
          : { action: "add" }),
        text: edit.text,
        expectedRevision: edit.revision,
      })
    )
      setEdit(null);
  }
  async function move(index: number, offset: number) {
    if (!saved.data) return;
    const order = messages.map((message) => message.id);
    const item = order.splice(index, 1)[0];
    if (!item) return;
    order.splice(index + offset, 0, item);
    await saved.write({ action: "reorder", order, expectedRevision: saved.data.revision });
  }
  return (
    <section aria-label="Saved messages" className="min-w-0 text-ui">
      <details open={messages.length > 0 || undefined}>
        <summary className="cursor-pointer rounded px-1 py-1 text-meta text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
          Saved for later{messages.length > 0 ? ` · ${messages.length}` : ""}
        </summary>
        {saved.isLoading && <Skeleton className="h-12 w-full" />}
        {saved.error && (
          <div role="alert">
            <FailureMessage failure={describeFailure(saved.error)} />
            <Button variant="outline" size="sm" onClick={() => void saved.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {saved.data && messages.length === 0 && (
          <p className="p-2 text-meta text-muted-foreground">No saved messages.</p>
        )}
        <ol ref={list} className="max-h-64 overflow-y-auto divide-y divide-border">
          {messages.map((message, index) => (
            <li
              key={message.id}
              data-focus-row={message.id}
              tabIndex={-1}
              className="py-2"
              data-testid="saved-message"
            >
              <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">
                {message.text}
              </p>
              {!readOnly && (
                <div className="mt-1 flex items-center gap-1">
                  <IconButton
                    label="Send saved message now"
                    size="icon-sm"
                    disabledReason={saved.busy ? "Saving…" : (reason ?? undefined)}
                    onClick={async () => {
                      if (
                        saved.data &&
                        (await saved.write({
                          action: "send",
                          id: message.id,
                          expectedRevision: saved.data.revision,
                        }))
                      )
                        onSent?.();
                    }}
                  >
                    <SendIcon />
                  </IconButton>
                  <IconButton
                    label="Edit saved message"
                    size="icon-sm"
                    disabledReason={rowBusy ? "Finish the current edit first." : undefined}
                    onClick={() =>
                      setEdit({
                        id: message.id,
                        text: message.text,
                        revision: saved.data?.revision ?? 0,
                      })
                    }
                  >
                    <PencilIcon />
                  </IconButton>
                  <IconButton
                    label="Move message up"
                    size="icon-sm"
                    disabledReason={
                      rowBusy
                        ? "Finish the current edit first."
                        : index === 0
                          ? "Already first"
                          : undefined
                    }
                    onClick={() => void move(index, -1)}
                  >
                    <ArrowUpIcon />
                  </IconButton>
                  <IconButton
                    label="Move message down"
                    size="icon-sm"
                    disabledReason={
                      rowBusy
                        ? "Finish the current edit first."
                        : index === messages.length - 1
                          ? "Already last"
                          : undefined
                    }
                    onClick={() => void move(index, 1)}
                  >
                    <ArrowDownIcon />
                  </IconButton>
                  <IconButton
                    label="Delete saved message"
                    size="icon-sm"
                    className="ml-auto"
                    disabledReason={rowBusy ? "Finish the current edit first." : undefined}
                    onClick={() => {
                      if (saved.data)
                        void saved.write({
                          action: "delete",
                          id: message.id,
                          expectedRevision: saved.data.revision,
                        });
                    }}
                  >
                    <Trash2Icon />
                  </IconButton>
                </div>
              )}
            </li>
          ))}
        </ol>
        {!readOnly && edit && (
          <div className="rounded-md border border-border">
            {saved.data && edit.revision !== saved.data.revision && (
              <p className="px-3 pt-2 text-meta text-muted-foreground">
                {messages.some((message) => message.id === edit.id)
                  ? "The saved version above changed. Your edit is kept below."
                  : "This message was deleted elsewhere. Your edit is kept below."}
              </p>
            )}
            <ReferenceField
              task={task}
              label="Edit saved message"
              inputRef={editInput}
              value={edit.text}
              onChange={(text) => setEdit({ ...edit, text })}
              onSubmit={() => void finishEdit()}
              disabled={saved.busy}
            />
            <div className="flex flex-wrap gap-2 p-2">
              <Button
                size="sm"
                variant="outline"
                disabled={saved.busy || !edit.text.trim()}
                onClick={() => void finishEdit()}
              >
                {messages.some((message) => message.id === edit.id)
                  ? "Save changes"
                  : "Save as new message"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              {saved.data && edit.revision !== saved.data.revision && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setEdit({ ...edit, revision: saved.data?.revision ?? edit.revision })
                  }
                >
                  Keep edit against latest
                </Button>
              )}
            </div>
          </div>
        )}
        {saved.failure && (
          <div role="alert" className="py-2 text-danger-foreground">
            <FailureMessage failure={saved.failure} />
          </div>
        )}
      </details>
    </section>
  );
}
