import type { Changes, Task } from "@shared/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon, Maximize2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { reloadAfterConflict } from "@/lib/data";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { Truncated } from "@/ui/layout";
import { DiffView, MAX_DIFF_ROWS } from "./DiffView";
import { parseFileDiff, splitDiffByFile } from "./diff";
import { composeDiffMessage, type SelectedLine } from "./diff-selection";
import { ReferenceField } from "./ReferenceField";
import { messageSendReason, useSavedMessages } from "./saved-messages";

export function DiffReview({
  task,
  changes,
  requestedFile,
}: {
  task: Task;
  changes: Changes;
  requestedFile: string | null;
}) {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [openPaths, setOpenPaths] = useState(new Set(requestedFile ? [requestedFile] : []));
  const [selection, setSelection] = useState<{
    diff: string;
    lines: SelectedLine[];
    anchor: number | null;
  }>({ diff: changes.diff, lines: [], anchor: null });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const saved = useSavedMessages(task.id);
  const parsed = useMemo(() => {
    const sections = splitDiffByFile(changes.diff, changes.files);
    return changes.files.map((file) => ({
      file,
      rows: parseFileDiff(sections.get(file.path) ?? ""),
    }));
  }, [changes]);
  const flat = useMemo(
    () =>
      parsed.flatMap(({ file, rows }) =>
        rows
          .slice(0, MAX_DIFF_ROWS)
          .flatMap((row, index): SelectedLine[] =>
            row.kind === "hunk" || row.kind === "note" ? [] : [{ path: file.path, index, row }],
          ),
      ),
    [parsed],
  );
  const stale = selection.lines.length > 0 && selection.diff !== changes.diff;
  const readOnly = task.archivedAt !== null;
  function select(path: string, index: number, extend: boolean) {
    const at = flat.findIndex((line) => line.path === path && line.index === index);
    const line = flat[at];
    if (!line) return;
    setSelection((before) => {
      const previous =
        before.diff === changes.diff ? before : { diff: changes.diff, lines: [], anchor: null };
      const picked = new Set(previous.lines.map((item) => `${item.path}\0${item.index}`));
      if (extend && previous.anchor !== null) {
        for (const entry of flat.slice(
          Math.min(at, previous.anchor),
          Math.max(at, previous.anchor) + 1,
        ))
          picked.add(`${entry.path}\0${entry.index}`);
      } else {
        const key = `${path}\0${index}`;
        if (picked.has(key)) picked.delete(key);
        else picked.add(key);
      }
      return {
        diff: changes.diff,
        lines: flat.filter((entry) => picked.has(`${entry.path}\0${entry.index}`)),
        anchor: extend ? (previous.anchor ?? at) : at,
      };
    });
  }
  async function submit(save: boolean) {
    if (sending || saved.busy || stale || readOnly || !selection.lines.length) return;
    const message = composeDiffMessage(text, selection.lines);
    const draft = text;
    if (save) {
      if (
        !saved.data ||
        !(await saved.write({
          action: "add",
          text: message,
          expectedRevision: saved.data.revision,
        }))
      )
        return;
    } else {
      if (messageSendReason(task)) return;
      setSending(true);
      try {
        await api.tasks.send(task.id, { text: message, expectedRevision: task.revision });
      } catch (error) {
        await reloadAfterConflict(error, client, { queryKey: ["state"] });
        toastFailure("Could not send the selected lines", error);
        return;
      } finally {
        setSending(false);
      }
    }
    setText((current) => (current === draft ? "" : current));
    setSelection({ diff: changes.diff, lines: [], anchor: null });
  }
  const content = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <ul className="flex min-w-0 flex-col gap-2">
          {parsed.map(({ file, rows }) => {
            const open = openPaths.has(file.path);
            const selected = new Set(
              stale
                ? []
                : selection.lines
                    .filter((line) => line.path === file.path)
                    .map((line) => line.index),
            );
            return (
              <li
                key={file.path}
                className="min-w-0 overflow-hidden rounded-md border border-border"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`${file.status[0]?.toUpperCase()}${file.status.slice(1)}: ${file.path}`}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : undefined}
                  onClick={() =>
                    setOpenPaths((current) => {
                      const next = new Set(current);
                      if (next.has(file.path)) next.delete(file.path);
                      else next.add(file.path);
                      return next;
                    })
                  }
                  className="flex min-h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-ui hover:bg-accent"
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")}
                  />
                  <Truncated className="min-w-0 font-mono text-mono">{file.path}</Truncated>
                  <span className="ml-auto shrink-0 font-mono text-meta">
                    <span className="text-success-foreground">+{file.added}</span>{" "}
                    <span className="text-danger-foreground">−{file.removed}</span>
                  </span>
                </button>
                {open &&
                  (file.binary || rows.length === 0 ? (
                    <p className="p-3 text-meta text-muted-foreground">
                      {file.binary
                        ? "A binary file; its contents are not shown."
                        : file.status === "renamed"
                          ? "Renamed without changes."
                          : "No line changes to show."}
                    </p>
                  ) : (
                    <DiffView
                      rows={rows}
                      label={`Changes to ${file.path}`}
                      className={expanded ? "" : "max-h-[60vh] overflow-y-auto"}
                      selected={selected}
                      onSelectLine={
                        readOnly ? undefined : (index, extend) => select(file.path, index, extend)
                      }
                    />
                  ))}
              </li>
            );
          })}
        </ul>
      </div>
      {!readOnly && selection.lines.length > 0 && (
        <section
          aria-label="Compose from selected lines"
          className="shrink-0 rounded-lg border border-border bg-surface"
        >
          <div className="flex items-center gap-2 px-3 pt-2 text-meta text-muted-foreground">
            <span>{selection.lines.length} selected lines</span>
            <Hint label="About selecting lines">
              Select lines with +. Shift-click extends the selection across files. Your message
              includes a labelled snippet.
            </Hint>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              disabled={sending || saved.busy}
              onClick={() => setSelection({ diff: changes.diff, lines: [], anchor: null })}
            >
              Clear selection
            </Button>
          </div>
          {stale && (
            <p role="status" className="px-3 text-meta text-warning-foreground">
              The diff changed. Select the lines again before sending.
            </p>
          )}
          <ReferenceField
            task={task}
            label="Message about selected lines"
            value={text}
            onChange={setText}
            placeholder="What should change?"
            disabled={sending || saved.busy}
            onSubmit={() => void submit(Boolean(messageSendReason(task)))}
          />
          <div className="flex flex-wrap justify-end gap-2 p-2">
            <Button
              size="sm"
              variant="outline"
              disabled={saved.busy || sending || stale || !saved.data}
              onClick={() => void submit(true)}
            >
              Save for later
            </Button>
            <Button
              size="sm"
              disabled={saved.busy || sending || stale || Boolean(messageSendReason(task))}
              title={messageSendReason(task) ?? undefined}
              onClick={() => void submit(false)}
            >
              Send message
            </Button>
          </div>
          {saved.failure && (
            <div role="alert" className="p-2 text-meta text-danger-foreground">
              <FailureMessage failure={saved.failure} />
            </div>
          )}
        </section>
      )}
    </div>
  );
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpenPaths(new Set(changes.files.map((file) => file.path)));
          setExpanded(true);
        }}
      >
        <Maximize2Icon />
        Expand diff
      </Button>
      {!expanded && content}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent
          className="flex h-[calc(100dvh-2rem)] max-w-none flex-col gap-3 p-3 md:p-5"
          aria-describedby={undefined}
        >
          <DialogTitle className="shrink-0 min-w-0 pr-8">
            <Truncated>Changes · {task.title}</Truncated>
          </DialogTitle>
          <DialogDescription className="sr-only">
            Review changed files and select lines to compose a message.
          </DialogDescription>
          {content}
        </DialogContent>
      </Dialog>
    </>
  );
}
