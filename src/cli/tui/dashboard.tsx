import { type Item, type Task, taskReadStateSchema, taskSchema } from "@shared/contracts";
import { statusLabel } from "@shared/task-display";
import { Box, Text, useApp, useInput, usePaste, useWindowSize } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import wrapAnsi from "wrap-ansi";
import type { ApiClient } from "../client";
import { Editor } from "./editor";
import type { TuiLive } from "./live";
import { itemText, taskRows, terminalText } from "./model";

type Pending = Extract<Item, { kind: "permission" | "question" }>;
interface Modal {
  task: Task;
  request?: Pending;
}
const HELP = `Navigation
↑/↓ or j/k  Select task
p           Cycle projects (including All)
Enter       Expand/collapse flow steps; open output
Tab         Switch list/output in a narrow terminal
PgUp/PgDn   Scroll output or help
Home/End    Oldest loaded output / follow live output
[           Load older history

Actions
m           Compose; @ files, / engine commands
Tab         Insert completion; ↑/↓ choose
Enter       Send message or answer
Esc         Close editor; draft stays with its task
g           Answer the first pending question/permission
s           Start a To do task; otherwise stop running work
r           Resume interrupted or failed work
x           Cancel running work (same core Stop as the CLI)

R           Reload state and output after an error
?           Toggle help
q / Ctrl+C  Exit (tasks keep running)

Markers
○ To do · ● Working · ◐ Review · ✓ Done
! Needs your attention · • Unread output

Use the browser or vataha add to create tasks.
Flow cards: Enter expands their tasks and block progress.
Flow approvals and retries stay in the browser.`;

export function Dashboard({
  api,
  live,
  initialProject,
}: {
  api: ApiClient;
  live: TuiLive;
  initialProject: string | null;
}) {
  const snapshot = useSyncExternalStore(live.subscribe, live.getSnapshot);
  const { columns, rows: height } = useWindowSize();
  const { exit } = useApp();
  const [projectId, setProjectId] = useState(initialProject);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState(false);
  const [help, setHelp] = useState(false);
  const [offset, setOffset] = useState(0);
  const [modal, setModal] = useState<Modal | null>(null);
  const [busy, setBusy] = useState(false);
  const drafts = useRef(new Map<string, string>());
  const state = snapshot.state;
  const tasks = state ? taskRows(state, projectId, expanded) : [];
  const task = tasks.find((row) => row.id === selectedId) ?? tasks[0];
  const index = tasks.findIndex((row) => row.id === task?.id);
  const narrow = columns < 90;
  const bodyHeight = Math.max(1, height - (modal ? 8 : 5));
  const listWidth = narrow ? columns : Math.max(28, Math.floor(columns * 0.37));
  const outputWidth = narrow ? columns : columns - listWidth - 1;
  const currentItems = snapshot.taskId === task?.id ? snapshot.items.items : [];
  const content = modal?.request
    ? answerText(modal.request, currentItems)
    : help
      ? HELP
      : detailText(currentItems, task, snapshot.run);
  const paneWidth = modal || help ? columns : outputWidth;
  const lines = wrapAnsi(terminalText(content), Math.max(1, paneWidth - 2), {
    hard: true,
    trim: false,
  }).split("\n");
  const maxOffset = Math.max(0, lines.length - bodyHeight);
  const scroll = Math.min(offset, maxOffset);
  const visibleLines = lines.slice(
    Math.max(0, lines.length - bodyHeight - scroll),
    lines.length - scroll,
  );

  useEffect(() => {
    live.select(task?.id ?? null);
    setOffset(0);
  }, [live, task?.id]);

  useEffect(() => {
    if (
      !task ||
      snapshot.taskId !== task.id ||
      snapshot.loading ||
      !snapshot.loaded ||
      modal ||
      help ||
      (narrow && !detail) ||
      offset !== 0 ||
      task.readState.outputSeq <= task.readState.seenSeq
    )
      return;
    void api("POST", `/api/tasks/${encodeURIComponent(task.id)}/seen`, taskReadStateSchema, {
      throughSeq: task.readState.outputSeq,
      expectedRevision: task.readState.revision,
    }).then(() => {
      void live.refresh();
    }, live.fail);
  }, [
    api,
    live,
    task,
    snapshot.taskId,
    snapshot.loading,
    snapshot.loaded,
    modal,
    help,
    narrow,
    detail,
    offset,
  ]);

  async function action(command: "start" | "stop" | "continue") {
    if (!task || busy) return;
    if (task.kind === "flow") {
      live.fail(new Error("Expand the flow with Enter. Use the browser for flow controls."));
      return;
    }
    setBusy(true);
    live.clearError();
    try {
      const updated = await api(
        "POST",
        `/api/tasks/${encodeURIComponent(task.id)}/${command}`,
        taskSchema,
        undefined,
        task.revision,
      );
      live.applyTask(updated);
    } catch (error) {
      live.fail(error);
      await live.refresh();
    } finally {
      setBusy(false);
    }
  }
  function close() {
    setModal(null);
    setOffset(0);
  }
  function submitted(updated?: Task) {
    if (updated) live.applyTask(updated);
    setModal(null);
    setOffset(0);
    void live.details();
    void live.refresh();
  }
  // Pasted shortcuts must never start, stop, or approve work.
  usePaste(() => {}, { isActive: !modal });
  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      exit();
      return;
    }
    if ((!modal || columns < 24 || height < 10) && input === "q") {
      exit();
      return;
    }
    if (key.ctrl || key.meta) return;
    if (key.pageUp) {
      setOffset(Math.min(maxOffset, scroll + bodyHeight));
      return;
    }
    if (key.pageDown) {
      setOffset(Math.max(0, scroll - bodyHeight));
      return;
    }
    if (modal) return;
    if (help && (key.downArrow || key.upArrow || input === "j" || input === "k")) {
      setOffset(Math.max(0, Math.min(maxOffset, scroll + (key.upArrow || input === "k" ? 1 : -1))));
      return;
    }
    if (input === "?") {
      setHelp((value) => !value);
      setOffset(help ? 0 : Number.MAX_SAFE_INTEGER);
      setDetail(true);
      return;
    }
    if (key.escape) {
      setHelp(false);
      setDetail(false);
      return;
    }
    if (key.home) {
      setOffset(maxOffset);
      return;
    }
    if (key.end) {
      setOffset(0);
      return;
    }
    if (input === "R") {
      live.clearError();
      void live.refresh();
      void live.details();
      return;
    }
    if (input === "[" && snapshot.items.hasMore && !snapshot.loading) {
      void live.details(true);
      return;
    }
    if (input === "p" && state) {
      const projects = [null, ...state.projects.map((project) => project.id)];
      setProjectId(projects[(projects.indexOf(projectId) + 1) % projects.length] ?? null);
      setSelectedId(null);
      return;
    }
    if (key.tab) {
      setDetail((value) => !value);
      return;
    }
    if (key.downArrow || input === "j" || key.upArrow || input === "k") {
      const next = Math.max(
        0,
        Math.min(tasks.length - 1, index + (key.upArrow || input === "k" ? -1 : 1)),
      );
      setSelectedId(tasks[next]?.id ?? null);
      return;
    }
    if (key.return && task) {
      if (task.kind === "flow")
        setExpanded((previous) => {
          const next = new Set(previous);
          if (next.has(task.id)) next.delete(task.id);
          else next.add(task.id);
          return next;
        });
      setDetail(true);
      return;
    }
    if (busy || help || !task || columns < 24 || height < 10) return;
    if (input === "m" && task.kind !== "flow") {
      setModal({ task });
      setDetail(true);
      live.clearError();
      return;
    }
    if (input === "g") {
      const pending = currentItems.find(
        (item): item is Pending =>
          (item.kind === "permission" || item.kind === "question") && item.status === "pending",
      );
      if (pending) {
        setModal({ task, request: pending });
        setDetail(true);
        setOffset(Number.MAX_SAFE_INTEGER);
        live.clearError();
      } else
        live.fail(
          new Error(
            snapshot.items.hasMore
              ? "No request in this page. Press [ to load older history."
              : "No pending question or permission. Flow gates are answered in the browser.",
          ),
        );
      return;
    }
    if (input === "s") void action(task.status === "todo" ? "start" : "stop");
    if (input === "r") void action("continue");
    if (input === "x") void action("stop");
  });

  const output = visibleLines.join("\n");
  if (columns < 24 || height < 10) return <Text wrap="truncate">Resize to 24×10 · q quit</Text>;
  return (
    <Box flexDirection="column" width={columns} height={height}>
      <Text bold wrap="truncate">
        Vataha ·{" "}
        {terminalText(
          state?.projects.find((project) => project.id === projectId)?.name ?? "All projects",
        )}{" "}
        · {snapshot.connection}
        {busy ? " · Working…" : ""}
      </Text>
      <Box height={bodyHeight} flexDirection="row" overflow="hidden">
        {!modal && !help && (!narrow || !detail) && (
          <Box width={listWidth} flexDirection="column" paddingRight={1}>
            {!state ? (
              <Text dimColor>
                {snapshot.error ? "Could not load tasks. R retry" : "Loading tasks…"}
              </Text>
            ) : tasks.length === 0 ? (
              <Text>No tasks. p projects · vataha add</Text>
            ) : (
              tasks
                .slice(Math.max(0, index - bodyHeight + 1), Math.max(bodyHeight, index + 1))
                .map((row) => (
                  <Text key={row.id} inverse={row.id === task?.id} wrap="truncate">
                    {row.id === task?.id ? "›" : " "}
                    {row.parentTaskId ? "  " : ""}
                    {row.kind === "flow" ? (expanded.has(row.id) ? "▾" : "▸") : GLYPHS[row.status]}
                    {row.attention ? "!" : " "}
                    {row.readState.outputSeq > row.readState.seenSeq ? "•" : " "}{" "}
                    {terminalText(row.title)} · {statusLabel(row.status, row.attention)}
                  </Text>
                ))
            )}
          </Box>
        )}
        {(modal || help || !narrow || detail) && (
          <Box width={modal || help ? columns : outputWidth} flexDirection="column" paddingLeft={1}>
            <Text>
              {output ||
                (snapshot.loading ? "Loading output…" : "No output yet. s Start · m Message")}
            </Text>
          </Box>
        )}
      </Box>
      <Text dimColor wrap="truncate">
        {task
          ? `${terminalText(task.title)} · ${statusLabel(task.status, task.attention)}`
          : "Select a task"}
        {snapshot.loading ? " · Loading…" : ""}
        {snapshot.items.hasMore ? " · [ older" : ""}
        {scroll ? " · End follows live" : ""}
      </Text>
      <Text wrap="truncate">
        {snapshot.error ? `! ${terminalText(snapshot.error)} · R reload; drafts kept` : ""}
      </Text>
      {modal ? (
        <Editor
          key={`${modal.task.id}:${modal.request?.id ?? "message"}`}
          api={api}
          task={modal.task}
          request={modal.request}
          draft={drafts.current.get(`${modal.task.id}:${modal.request?.id ?? "message"}`) ?? ""}
          saveDraft={(text) =>
            drafts.current.set(`${modal.task.id}:${modal.request?.id ?? "message"}`, text)
          }
          close={close}
          submitted={submitted}
          failed={live.writeFailed}
          width={columns}
        />
      ) : (
        <Text dimColor wrap="truncate">
          {task?.kind === "flow"
            ? "↑↓ j/k · Enter steps · p project · ? help · q quit"
            : task
              ? "↑↓ j/k · p project · m message · g answer · s start/stop · ? help · q quit"
              : "p project · R reload · ? help · q quit"}
        </Text>
      )}
    </Box>
  );
}

const GLYPHS = { todo: "○", working: "●", needs_you: "●", review: "◐", done: "✓" };
function detailText(
  items: Item[],
  task: Task | undefined,
  run: ReturnType<TuiLive["getSnapshot"]>["run"],
): string {
  if (run)
    return [
      task?.title ?? "Flow run",
      run.status,
      run.state.waiting?.reason ?? run.state.blocked?.reason ?? "",
      ...run.snapshot.blocks.map((block) => {
        const active = run.state.active.some((entry) => entry.blockId === block.id);
        const handoffs = run.state.handoffs.filter((entry) => entry.blockId === block.id);
        return `${active ? "●" : handoffs.length ? "✓" : "○"} ${block.name} (${block.type})\n${handoffs.map((handoff) => handoff.summary).join("\n")}`;
      }),
    ].join("\n");
  return items.map(itemText).join("\n\n");
}

function answerText(request: Pending, items: Item[]): string {
  const tool = items.find(
    (item) =>
      item.kind === "tool_call" &&
      request.kind === "permission" &&
      item.toolCallId === request.toolCallId,
  );
  const options = request.options
    .map(
      (option, position) => `${position + 1}. ${typeof option === "string" ? option : option.name}`,
    )
    .join("\n");
  const prompt =
    request.kind === "question"
      ? request.text
      : `${tool ? itemText(tool) : request.toolCallId}\n${request.planReview?.text ?? ""}`;
  return `${prompt}\n${options}${request.kind === "permission" ? "\n0. Reject" : "\nOr type an answer"}`;
}
