import { findAtTokens, neutralizeReferences } from "@shared/at-refs";
import type { ContentBlock, ItemOfKind, LaunchSnapshot, RoomWithMembers } from "@shared/contracts";
import { splitLaunchPrompt } from "@shared/launch-prompt";
import { useQuery } from "@tanstack/react-query";
import {
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  type LucideIcon,
  MessagesSquareIcon,
  MoveRightIcon,
  PlayIcon,
  ReplyIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TerminalIcon,
  ToggleLeftIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { createContext, memo, type ReactNode, use, useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "@/lib/api";
import { useRoom } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { clock, relativeTime, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar } from "@/ui/identity";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { DiffView } from "./DiffView";
import { type DiffRow, diffCounts, lineDiff } from "./diff";
import { Markdown } from "./Markdown";
import { ProposalCard } from "./ProposalCard";
import { SentFiles } from "./TaskFiles";
import {
  type Block,
  type CheckRound,
  type CommandNotice,
  failedCount,
  type NoticeOffers,
  noticeNextStep,
  type Permission,
  planProgress,
  type QueueState,
  runningEntry,
  shortDuration,
  type ToolCall,
  thoughtMs,
  toolCommand,
  type WorkEntry,
  workSummary,
} from "./transcript";

/** One block of the conversation. Memoised: a streaming delta re-renders only its block. */
export const BlockView = memo(function BlockView({ block }: { block: Block }) {
  const readOnly = use(ReadOnlyChat);
  switch (block.kind) {
    case "user":
      return <UserBubble item={block.item} queue={block.queue} />;
    case "text":
      return <AgentText item={block.item} streaming={block.streaming} />;
    case "work":
      return <WorkGroup entries={block.entries} />;
    case "plan":
      return <PlanLine item={block.item} />;
    case "permission":
      return <PermissionLine item={block.item} />;
    case "question":
      return <QuestionBlock item={block.item} />;
    case "digest":
      return <DigestChip item={block.item} />;
    case "check":
      return <CheckLine check={block.check} level={block.item.level} />;
    case "check_sent":
      return <CheckLine check={block.check} level="warning" />;
    case "setup":
      return <SetupLine command={block.command} level={block.item.level} />;
    case "continued":
      return <CentredLine icon={PlayIcon}>You asked the agent to continue</CentredLine>;
    case "outcome":
      return <CentredLine icon={CheckIcon}>Plan result sent to the assistant</CentredLine>;
    case "notice":
      return <NoticeLine item={block.item} />;
    case "proposal":
      return <ProposalCard item={block.item} readOnly={readOnly} />;
  }
}, sameBlock);

/** Blocks are rebuilt on every change; compare what they show, not the wrapper objects. */
function sameBlock(previous: { block: Block }, next: { block: Block }): boolean {
  const a = previous.block;
  const b = next.block;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === "work" && b.kind === "work") {
    return (
      a.entries.length === b.entries.length &&
      a.entries.every((entry, i) => {
        const other = b.entries[i];
        if (!other || other.kind !== entry.kind || other.item !== entry.item) return false;
        if (entry.kind === "thought" && other.kind === "thought") {
          return entry.streaming === other.streaming;
        }
        return (
          entry.kind === "tool" && other.kind === "tool" && entry.permission === other.permission
        );
      })
    );
  }
  if ("item" in a && "item" in b && a.item !== b.item) return false;
  if (a.kind === "text" && b.kind === "text") return a.streaming === b.streaming;
  if (a.kind === "user" && b.kind === "user") return a.queue === b.queue;
  return true;
}

/** Keep old pages out of a prepend's render, layout and paint without unmounting their controls. */
export const BlockPage = memo(
  function BlockPage({ blocks, searchTarget }: { blocks: Block[]; searchTarget?: string }) {
    return (
      <div className="-m-4 flex flex-col gap-5 p-4 [contain:content]">
        {blocks.map((block) => {
          const matched =
            searchTarget &&
            (block.kind === "work"
              ? block.entries.some(
                  (entry) =>
                    entry.item.id === searchTarget ||
                    (entry.kind === "tool" && entry.permission?.id === searchTarget),
                )
              : "item" in block && block.item.id === searchTarget);
          // Text and work already own their pagination anchors. Only a search match
          // needs another element for its outline; ordinary long chats stay compact.
          if (!matched && (block.kind === "text" || block.kind === "work"))
            return <BlockView key={block.key} block={block} />;
          return (
            <div
              key={block.key}
              data-block={block.kind}
              data-search-target={!!matched}
              className={matched ? "rounded-md outline-2 outline-offset-4 outline-ring" : undefined}
            >
              <SearchTarget value={matched ? searchTarget : null}>
                <BlockView block={block} />
              </SearchTarget>
            </div>
          );
        })}
      </div>
    );
  },
  (previous, next) =>
    previous.searchTarget === next.searchTarget &&
    previous.blocks.length === next.blocks.length &&
    previous.blocks.every((block, index) => {
      const other = next.blocks[index];
      return other !== undefined && sameBlock({ block }, { block: other });
    }),
);

// ─── The user ────────────────────────────────────────────────────────────────────────────

/** True for an archived task: its history shows, nothing in it can be acted on. */
export const ReadOnlyChat = createContext(false);
/** Opens only the work surrounding a history search result. */
export const SearchTarget = createContext<string | null>(null);
/** What the task offers now, for the next step under an error notice. */
export const ChatOffers = createContext<NoticeOffers>({ continue: false, send: false });

export const MessageActions = createContext<{
  launch?: LaunchSnapshot | null;
  insert?: (text: string) => void;
  assistant?: string;
}>({});

export function quotedMessage(text: string): string {
  const quoted = neutralizeReferences(text.trimEnd())
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quoted}\n\n`;
}

function MessageBar({ item }: { item: ItemOfKind<"user_message"> | ItemOfKind<"agent_message"> }) {
  const { launch, insert, assistant } = use(MessageActions);
  const user = item.kind === "user_message";
  const sender = launch?.sessionId === item.sessionId ? launch : null;
  const text = user ? splitLaunchPrompt(item.text).prompt : item.text;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 text-meta text-muted-foreground select-none",
        user && "justify-end",
      )}
    >
      {!user && (
        <>
          {sender?.color && sender.name ? (
            <AgentAvatar name={sender.name} color={sender.color} size="sm" />
          ) : (
            <BotIcon className="size-4 shrink-0" aria-hidden />
          )}
          <Truncated className="min-w-0 font-medium text-foreground">
            {sender?.name ?? assistant ?? "Agent"}
          </Truncated>
        </>
      )}
      <time
        className="shrink-0 tabular-nums"
        dateTime={new Date(item.createdAt).toISOString()}
        title={new Date(item.createdAt).toLocaleString()}
      >
        {clock(item.createdAt)}
      </time>
      <div
        className={cn(
          "flex shrink-0 items-center transition-opacity [@media(hover:hover)]:opacity-0 group-hover/message:opacity-100 focus-within:opacity-100",
          user ? "order-first" : "ml-auto",
        )}
      >
        <CopyButton label="Copy message" text={text} />
        {insert && (
          <IconButton
            size="icon-sm"
            label={user ? "Reuse message" : "Reply with quote"}
            onClick={() => insert(user ? text : quotedMessage(text))}
          >
            {user ? <RotateCcwIcon /> : <ReplyIcon />}
          </IconButton>
        )}
      </div>
    </div>
  );
}

function Bubble({ text }: { text: string }) {
  const parts = splitLaunchPrompt(text);
  return (
    <div className="max-w-full rounded-xl rounded-br-sm bg-surface-2 px-3.5 py-2 text-body whitespace-pre-wrap break-words">
      <span className="sr-only">You said: </span>
      {parts.instructions !== null && (
        <details className="mb-2 border-b border-border pb-2 text-ui">
          <summary className="cursor-pointer font-medium">Agent instructions</summary>
          <div className="mt-2 whitespace-pre-wrap">{parts.instructions}</div>
        </details>
      )}
      {parts.prompt}
    </div>
  );
}

/** The task's prompt while the task starts, before the core writes it as the first message. */
export function WaitingPrompt({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-end gap-1 pl-10" data-item-kind="user_message">
      <Bubble text={text} />
      <Badge variant="outline">Waiting for the task to start</Badge>
    </div>
  );
}

function UserBubble({ item, queue }: { item: ItemOfKind<"user_message">; queue: QueueState }) {
  const readOnly = use(ReadOnlyChat);
  return (
    <div className="group/message">
      <div className="flex flex-col items-end gap-1 pl-10" data-item-kind="user_message">
        <Bubble text={item.text} />
        <SentFiles paths={findAtTokens(item.text).map((token) => token.path)} />
        {queue && readOnly && <Badge variant="outline">Not sent</Badge>}
        {queue === "queued" && !readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" tabIndex={0}>
                Queued
              </Badge>
            </TooltipTrigger>
            <TooltipContent>Goes to the agent when its current turn ends.</TooltipContent>
          </Tooltip>
        )}
        {queue === "held" && !readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="warning" tabIndex={0}>
                Held
              </Badge>
            </TooltipTrigger>
            <TooltipContent>
              Held after a stop. It goes out first with your next message.
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <MessageBar item={item} />
    </div>
  );
}

// ─── The agent's prose ───────────────────────────────────────────────────────────────────

/** A caret after the last line while the message grows, inline when that line is prose. */
const STREAMING_CARET =
  "[&>:last-child]:after:ml-0.5 [&>:last-child]:after:inline-block [&>:last-child]:after:h-4 [&>:last-child]:after:w-1.5 [&>:last-child]:after:translate-y-0.5 [&>:last-child]:after:animate-status-pulse [&>:last-child]:after:rounded-sm [&>:last-child]:after:bg-foreground/70";

function AgentText({ item, streaming }: { item: ItemOfKind<"agent_message">; streaming: boolean }) {
  return (
    <div className="group/message relative" data-block="text">
      <MessageBar item={item} />
      <div className="mt-1" data-item-kind="agent_message">
        <Markdown text={item.text} className={streaming ? STREAMING_CARET : undefined} />
      </div>
    </div>
  );
}

// ─── Collapsed work ──────────────────────────────────────────────────────────────────────

/** A burst of thoughts and tool calls as one line that opens to its rows. */
function WorkGroup({ entries }: { entries: WorkEntry[] }) {
  const [expanded, setOpen] = useState(false);
  const searchTarget = use(SearchTarget);
  const open = expanded || searchTarget !== null;
  const running = runningEntry(entries);
  const now = useNow(running ? 1_000 : null);
  const failed = failedCount(entries);
  const listId = useId();
  const summary = workSummary(entries, now);

  return (
    <div className="flex flex-col" data-block="work" data-item-kind="work">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="-mx-2 flex h-8 min-w-0 items-center gap-1.5 self-start rounded-md px-2 text-ui text-muted-foreground before:mx-1.5 before:size-1.5 before:shrink-0 before:-rotate-45 before:border-r-[1.5px] before:border-b-[1.5px] before:transition-transform hover:bg-accent hover:text-foreground aria-expanded:before:rotate-45"
      >
        <Truncated>{summary}</Truncated>
        {running && (
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">
            <span aria-hidden>·</span>
            <span className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-info" />
            <Truncated>{running.kind === "thought" ? "Thinking" : running.item.title}</Truncated>
          </span>
        )}
        {failed > 0 && <span className="shrink-0 text-danger-foreground">· {failed} failed</span>}
      </button>
      {open && (
        <ul id={listId} className="mt-1 flex flex-col gap-0.5 border-l border-border pl-3">
          {entries.map((entry) => (
            <li
              key={entry.item.id}
              data-search-match={
                entry.item.id === searchTarget ||
                (entry.kind === "tool" && entry.permission?.id === searchTarget)
              }
            >
              {entry.kind === "thought" ? (
                <ThoughtRow thought={entry.item} streaming={entry.streaming} />
              ) : (
                <ToolRow tool={entry.item} permission={entry.permission} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RowToggle({
  open,
  onToggle,
  controls,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-ui hover:bg-accent"
    >
      {children}
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform",
          open && "rotate-90",
        )}
      />
    </button>
  );
}

function ThoughtRow({
  thought,
  streaming,
}: {
  thought: ItemOfKind<"agent_thought">;
  streaming: boolean;
}) {
  const [expanded, setOpen] = useState(false);
  const open = expanded || use(SearchTarget) === thought.id;
  const now = useNow(streaming ? 1_000 : null);
  const id = useId();
  return (
    <div>
      <RowToggle open={open} onToggle={() => setOpen((v) => !v)} controls={id}>
        <BrainIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Truncated className="text-muted-foreground">
          {streaming ? "Thinking…" : `Thought for ${shortDuration(thoughtMs(thought, false, now))}`}
        </Truncated>
      </RowToggle>
      {open && (
        <div id={id} className="py-1 pr-2 pl-8 text-ui whitespace-pre-wrap text-muted-foreground">
          {thought.text}
        </div>
      )}
    </div>
  );
}

const TOOL_ICON: Record<ToolCall["toolKind"], LucideIcon> = {
  read: FileTextIcon,
  edit: FilePenIcon,
  delete: Trash2Icon,
  move: MoveRightIcon,
  search: SearchIcon,
  execute: TerminalIcon,
  think: BrainIcon,
  fetch: GlobeIcon,
  switch_mode: ToggleLeftIcon,
  other: WrenchIcon,
};

/** One tool call: a human title, how it ended, and on click its input, output and diffs. */
function ToolRow({ tool, permission }: { tool: ToolCall; permission: Permission | null }) {
  const diffs = useMemo(
    () =>
      tool.content.flatMap((content) =>
        content.type === "diff"
          ? [{ path: content.path, rows: lineDiff(content.oldText ?? null, content.newText) }]
          : [],
      ),
    [tool.content],
  );
  // An edit shows its diff without a second click: the change is the point of the row.
  const [expanded, setOpen] = useState(diffs.length > 0);
  const searchTarget = use(SearchTarget);
  const open = expanded || searchTarget === tool.id || searchTarget === permission?.id;
  const id = useId();
  const Icon = TOOL_ICON[tool.toolKind];
  const counts = diffs.reduce(
    (sum, diff) => {
      const c = diffCounts(diff.rows);
      return { added: sum.added + c.added, removed: sum.removed + c.removed };
    },
    { added: 0, removed: 0 },
  );

  return (
    <div data-tool-status={tool.status}>
      <RowToggle open={open} onToggle={() => setOpen((v) => !v)} controls={id}>
        <ToolStatus status={tool.status} />
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Truncated>{tool.title}</Truncated>
        {diffs.length > 0 && (
          <span className="shrink-0 font-mono text-meta">
            <span className="text-success-foreground">+{counts.added}</span>{" "}
            <span className="text-danger-foreground">−{counts.removed}</span>
          </span>
        )}
        {permission && <PermissionChip permission={permission} />}
      </RowToggle>
      {open && (
        <div id={id} className="flex flex-col gap-2 py-1.5 pr-1 pl-8">
          <ToolDetails tool={tool} diffs={diffs} />
        </div>
      )}
    </div>
  );
}

function ToolStatus({ status }: { status: ToolCall["status"] }) {
  if (status === "completed") {
    return (
      <>
        <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
        <span className="sr-only">Done:</span>
      </>
    );
  }
  if (status === "failed") {
    return (
      <>
        <XIcon aria-hidden className="size-3.5 shrink-0 text-danger" />
        <span className="sr-only">Failed:</span>
      </>
    );
  }
  return (
    <>
      <span aria-hidden className="size-3.5 shrink-0 p-1">
        <span className="block size-1.5 animate-status-pulse rounded-full bg-info" />
      </span>
      <span className="sr-only">{status === "pending" ? "Waiting:" : "Running:"}</span>
    </>
  );
}

function PermissionChip({ permission }: { permission: Permission }) {
  if (permission.status === "pending") return <Badge variant="warning">Needs your answer</Badge>;
  if (permission.status === "cancelled") return <Badge variant="outline">Not answered</Badge>;
  const option = permission.options.find((o) => o.id === permission.selectedOptionId);
  const allowed = option?.kind.startsWith("allow") ?? false;
  return (
    <Badge variant={allowed ? "outline" : "danger"}>
      <ShieldCheckIcon aria-hidden />
      {option ? `You chose: ${option.name}` : "Refused"}
    </Badge>
  );
}

function ToolDetails({
  tool,
  diffs,
}: {
  tool: ToolCall;
  diffs: { path: string; rows: DiffRow[] }[];
}) {
  const command = toolCommand(tool);
  const output = tool.content.flatMap((content) =>
    content.type === "content" ? [content.content] : [],
  );
  const ranInTerminal = tool.content.some((content) => content.type === "terminal");
  const raw = tool.input === undefined ? null : JSON.stringify(tool.input, null, 2);
  const nothing = !command && output.length === 0 && diffs.length === 0 && !ranInTerminal;
  // A diff already names its file.
  const locations = tool.locations.filter(
    (l) => l.line || !diffs.some((diff) => diff.path === l.path),
  );

  return (
    <>
      {command && <OutputBox label="Command">{`$ ${command}`}</OutputBox>}
      {diffs.map((diff) => (
        <div key={diff.path} className="overflow-hidden rounded-md border border-border">
          <Truncated className="border-b border-border bg-surface-2 px-3 py-1 font-mono text-mono">
            {diff.path}
          </Truncated>
          <DiffView rows={diff.rows} label={`Changes to ${diff.path}`} />
        </div>
      ))}
      {output.length > 0 && (
        <OutputBox label="Output">{output.map(contentText).join("\n")}</OutputBox>
      )}
      <SentFiles
        paths={output.flatMap((content) =>
          content.type === "resource_link"
            ? [content.uri]
            : content.type === "resource"
              ? [content.resource.uri]
              : [],
        )}
      />
      {ranInTerminal && output.length === 0 && (
        <p className="text-meta text-muted-foreground">
          It ran in the engine's own terminal; its output is not shown here.
        </p>
      )}
      {locations.length > 0 && (
        <p className="text-meta text-muted-foreground">
          {locations.map((l) => (l.line ? `${l.path}:${l.line}` : l.path)).join(" · ")}
        </p>
      )}
      {nothing && !raw && <p className="text-meta text-muted-foreground">No details.</p>}
      {raw && !command && (
        <details className="text-meta text-muted-foreground">
          <summary className="cursor-pointer select-none">Input as sent</summary>
          <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-mono whitespace-pre-wrap text-foreground">
            {raw}
          </pre>
        </details>
      )}
    </>
  );
}

function contentText(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return block.text;
    case "resource_link":
      return `${block.title ?? block.name} (${block.uri})`;
    case "resource":
      return "text" in block.resource ? block.resource.text : block.resource.uri;
    case "image":
      return "[an image]";
    case "audio":
      return "[audio]";
  }
}

function OutputBox({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label text-muted-foreground">{label}</span>
      <pre className="max-h-72 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-mono whitespace-pre-wrap break-words">
        {children}
      </pre>
    </div>
  );
}

// ─── Plan, requests, room ────────────────────────────────────────────────────────────────

function PlanLine({ item }: { item: ItemOfKind<"plan"> }) {
  const [expanded, setOpen] = useState(false);
  const open = expanded || use(SearchTarget) !== null;
  const id = useId();
  const { done, total } = planProgress(item);
  return (
    <div data-item-kind="plan">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="-mx-2 flex h-8 items-center gap-1.5 rounded-md px-2 text-ui text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-4 transition-transform", open && "rotate-90")}
        />
        Updated the plan · {done} of {total} done
      </button>
      {open && <PlanList id={id} entries={item.entries} className="mt-1 pl-6" />}
    </div>
  );
}

export function PlanList({
  id,
  entries,
  className,
}: {
  id?: string;
  entries: ItemOfKind<"plan">["entries"];
  className?: string;
}) {
  return (
    <ol id={id} className={cn("flex flex-col gap-1 text-ui", className)}>
      {entries.map((entry, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: plan entries are positional
        <li key={index} className="flex items-start gap-2">
          <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
            {entry.status === "completed" ? (
              <CheckIcon className="size-3.5 text-success" />
            ) : entry.status === "in_progress" ? (
              <span className="size-2 animate-status-pulse rounded-full bg-info" />
            ) : (
              <span className="size-2.5 rounded-full border border-muted-foreground" />
            )}
          </span>
          <span className="sr-only">
            {entry.status === "completed"
              ? "Done: "
              : entry.status === "in_progress"
                ? "In progress: "
                : "To do: "}
          </span>
          <span
            className={cn(entry.status === "completed" && "text-muted-foreground line-through")}
          >
            {entry.content}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A permission whose tool call is not loaded (an older page). */
function PermissionLine({ item }: { item: Permission }) {
  return (
    <CentredLine icon={ShieldCheckIcon}>
      {item.status === "pending" ? "The agent asks for permission" : "Permission asked"}{" "}
      <PermissionChip permission={item} />
    </CentredLine>
  );
}

function QuestionBlock({ item }: { item: ItemOfKind<"question"> }) {
  const readOnly = use(ReadOnlyChat);
  return (
    <div className="flex flex-col gap-2" data-item-kind="question">
      <div className="flex flex-col gap-1">
        <span className="text-label text-muted-foreground">
          {item.purpose === "delivery_review" ? "Message delivery" : "Question"}
        </span>
        <p className="text-body whitespace-pre-wrap">{item.text}</p>
      </div>
      {item.status === "answered" && item.answer !== null && (
        <div className="flex flex-col items-end pl-10">
          <div className="rounded-xl rounded-br-sm bg-surface-2 px-3.5 py-2 text-body whitespace-pre-wrap">
            <span className="sr-only">Your answer: </span>
            {item.answer}
          </div>
        </div>
      )}
      {item.status === "pending" && (
        <p className="text-meta text-muted-foreground">
          {readOnly
            ? "Not answered."
            : item.purpose === "delivery_review"
              ? "Choose Resend or Discard below."
              : "Waiting for your answer below."}
        </p>
      )}
      {item.status === "cancelled" && (
        <p className="text-meta text-muted-foreground">Not answered — the turn ended first.</p>
      )}
    </div>
  );
}

function DigestChip({ item }: { item: ItemOfKind<"room_digest"> }) {
  const [expanded, setOpen] = useState(false);
  const open = expanded || use(SearchTarget) !== null;
  const room = useRoom(item.roomId).data;
  const id = useId();
  const count = item.messageIds.length;
  return (
    <div className="flex flex-col items-start" data-item-kind="room_digest">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-ui hover:bg-accent"
      >
        <MessagesSquareIcon aria-hidden className="size-4 text-muted-foreground" />
        {count} new room {count === 1 ? "message" : "messages"}
        {room && <span className="text-muted-foreground">in {room.name}</span>}
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
      </button>
      {open && <DigestMessages id={id} item={item} room={room} />}
    </div>
  );
}

function DigestMessages({
  id,
  item,
  room,
}: {
  id: string;
  item: ItemOfKind<"room_digest">;
  room: RoomWithMembers | null | undefined;
}) {
  const now = useNow();
  const query = useQuery({
    queryKey: ["room-messages", item.roomId, "digest", item.id],
    queryFn: ({ signal }) =>
      api.rooms.messages(
        item.roomId,
        { limit: 100, before: item.messageIds.reduce((max, id) => Math.max(max, id), 0) + 1 },
        signal,
      ),
  });
  const wanted = new Set(item.messageIds);
  const messages = query.data?.messages.filter((m) => wanted.has(m.id)) ?? [];
  return (
    <div id={id} className="mt-2 flex w-full flex-col gap-2 rounded-lg border border-border p-3">
      {query.isLoading && <p className="text-meta text-muted-foreground">Loading the messages…</p>}
      {query.error && (
        <p className="text-meta text-danger-foreground">
          Could not load the messages: {describeFailure(query.error).message}{" "}
          <Button variant="link" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </p>
      )}
      {messages.map((message) => (
        <div key={message.id} className="flex flex-col gap-0.5">
          <span className="text-meta text-muted-foreground">
            {senderName(message.sender, message.senderTaskId, room)} ·{" "}
            {relativeTime(message.createdAt, now)}
          </span>
          <p className="text-ui whitespace-pre-wrap">{message.text}</p>
        </div>
      ))}
      {query.data && messages.length < wanted.size && (
        <p className="text-meta text-muted-foreground">
          {wanted.size - messages.length} older{" "}
          {wanted.size - messages.length === 1 ? "message is" : "messages are"} in the room.
        </p>
      )}
      <Link to={`/rooms/${item.roomId}`} className="text-ui underline underline-offset-2">
        Open the room
      </Link>
    </div>
  );
}

/** "You", "Room", or the teammate's handle in the room. */
export function senderName(
  sender: "user" | "agent" | "system",
  taskId: string | null,
  room: RoomWithMembers | null | undefined,
): string {
  if (sender === "user") return "You";
  if (sender === "system") return "Room";
  const handle = room?.members.find((member) => member.taskId === taskId)?.handle;
  return handle ? `@${handle}` : "A teammate";
}

// ─── Lines the core writes ───────────────────────────────────────────────────────────────

function CentredLine({
  icon: Icon,
  tone = "muted",
  children,
}: {
  icon?: LucideIcon;
  tone?: "muted" | "success" | "warning" | "danger";
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-center gap-1.5 text-center text-ui",
        TONE_TEXT[tone],
      )}
    >
      {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
      <Truncated className="min-w-0">{children}</Truncated>
    </div>
  );
}

const TONE_TEXT = {
  muted: "text-muted-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  danger: "text-danger-foreground",
} as const;

/** A centred line that opens to a block of text (a command's output, a long notice). */
function ExpandableLine({
  icon,
  tone,
  title,
  body,
  footer,
}: {
  icon: LucideIcon;
  tone: keyof typeof TONE_TEXT;
  title: ReactNode;
  body: string;
  footer?: ReactNode;
}) {
  const [expanded, setOpen] = useState(false);
  const open = expanded || use(SearchTarget) !== null;
  const id = useId();
  const Icon = icon;
  if (body === "" && !footer)
    return (
      <CentredLine icon={icon} tone={tone}>
        {title}
      </CentredLine>
    );
  return (
    <div className="flex flex-col items-center gap-2">
      {body === "" ? (
        <CentredLine icon={icon} tone={tone}>
          {title}
        </CentredLine>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-2 text-center text-ui hover:bg-accent",
            TONE_TEXT[tone],
          )}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          <Truncated className="min-w-0">{title}</Truncated>
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", open && "rotate-90")}
          />
        </button>
      )}
      {open && body !== "" && (
        <pre
          id={id}
          className="max-h-72 w-full overflow-auto rounded-md bg-surface-2 p-2 font-mono text-mono whitespace-pre-wrap text-foreground"
        >
          {body}
        </pre>
      )}
      {footer && <p className="text-meta text-muted-foreground">{footer}</p>}
    </div>
  );
}

const RESULT_TEXT: Record<CheckRound["result"], string> = {
  passed: "passed",
  failed: "failed",
  timed_out: "ran too long",
  could_not_run: "could not run",
};

function CheckLine({ check, level }: { check: CheckRound; level: "info" | "warning" | "error" }) {
  const passed = check.result === "passed";
  const tone = passed
    ? "success"
    : level === "error" || check.result === "could_not_run"
      ? "danger"
      : "warning";
  const title = (
    <>
      Check {RESULT_TEXT[check.result]}
      {check.exitCode && ` (exit ${check.exitCode})`}
      {check.command && (
        <>
          {" · "}
          <code className="font-mono text-mono">{check.command}</code>
        </>
      )}
    </>
  );
  const footer = check.sentToAgent
    ? "The output went to the agent to fix; the check runs again after its turn."
    : check.result === "could_not_run"
      ? "Fix the check command in the project's settings, then continue the task."
      : !passed && level === "error"
        ? "No fix rounds are left. Review the changes, or send the agent a message."
        : undefined;
  return (
    <ExpandableLine
      icon={passed ? CheckIcon : CircleAlertIcon}
      tone={tone}
      title={title}
      body={check.output}
      footer={footer}
    />
  );
}

function SetupLine({
  command,
  level,
}: {
  command: CommandNotice;
  level: "info" | "warning" | "error";
}) {
  const passed = command.result === "passed";
  return (
    <ExpandableLine
      icon={passed ? CheckIcon : CircleAlertIcon}
      tone={passed ? "muted" : level === "error" ? "danger" : "warning"}
      title={
        <>
          Setup {RESULT_TEXT[command.result]}
          {command.exitCode && ` (exit ${command.exitCode})`} ·{" "}
          <code className="font-mono text-mono">{command.command}</code>
        </>
      }
      body={command.output}
    />
  );
}

/** What to do after an error the core wrote into the chat. */

function NoticeLine({ item }: { item: ItemOfKind<"notice"> }) {
  const nextStep = noticeNextStep(item.text, item.level, use(ChatOffers));
  const [first = "", ...rest] = item.text.split("\n");
  const body = rest.join("\n").trim();
  const automatic = /^(Allowed|Refused) by rule: /.test(item.text);
  if (item.compaction)
    return (
      <div className="text-ui text-muted-foreground">
        <p>{item.text}</p>
        {item.compaction.summary && (
          <details className="mt-2 rounded-md border border-border p-3">
            <summary className="cursor-pointer">Compaction summary</summary>
            <div className="mt-3 text-foreground">
              <Markdown text={item.compaction.summary} />
            </div>
          </details>
        )}
        {item.compaction.error && (
          <p className="text-warning-foreground">{item.compaction.error}</p>
        )}
      </div>
    );
  if (item.level === "error" || (item.level === "warning" && !automatic)) {
    return (
      <div
        className={cn(
          "flex flex-col gap-1 rounded-lg px-3 py-2",
          item.level === "error" ? "bg-danger-tint" : "bg-warning-tint",
        )}
        data-item-kind="notice"
      >
        <p
          className={cn(
            "flex items-start gap-1.5 text-ui",
            item.level === "error" ? "text-danger-foreground" : "text-warning-foreground",
          )}
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="whitespace-pre-wrap">
            <InlineCode text={first} />
          </span>
        </p>
        {body && (
          <pre className="max-h-48 overflow-auto font-mono text-mono whitespace-pre-wrap">
            {body}
          </pre>
        )}
        {nextStep && <p className="pl-5.5 text-meta text-foreground">{nextStep}</p>}
      </div>
    );
  }
  return (
    <ExpandableLine
      icon={automatic ? ShieldCheckIcon : CircleAlertIcon}
      tone={item.level === "warning" ? "warning" : "muted"}
      title={automatic ? `${first.replace(" by rule: ", " automatically: ")}` : first}
      body={body}
    />
  );
}
