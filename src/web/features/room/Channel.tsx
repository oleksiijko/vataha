import type { RoomMessage, RoomWithMembers } from "@shared/contracts";
import { ArrowDown, Check, ReplyIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { useRoomMessages } from "@/lib/room-messages";
import { clock, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState } from "@/ui/states";
import { MemberAvatar, UserMark } from "./avatars";
import { Composer } from "./Composer";
import { type Directory, senderName } from "./members";
import { mentionSegments } from "./mentions";
import { groupMessages, namedMembers } from "./messages";

/** Closer than this to the bottom counts as "at the bottom", so new messages keep it pinned. */
const PIN_SLACK_PX = 48;
/** Older messages load when the view is this close to the top. */
const LOAD_OLDER_PX = 240;

type ChannelProps = {
  room: RoomWithMembers;
  directory: Directory;
  feed: ReturnType<typeof useRoomMessages>;
  messageActions?: (message: RoomMessage) => ReactNode;
};

export function Channel({
  room,
  directory,
  feed,
  readOnly,
  messageActions,
}: ChannelProps & { readOnly?: boolean }) {
  const reply = useRef<((taskId: string) => void) | null>(null);
  const [sentId, setSentId] = useState<number | null>(null);
  return (
    <>
      <MessageFeed
        room={room}
        directory={directory}
        feed={feed}
        messageActions={readOnly ? undefined : messageActions}
        sentId={sentId}
        onReply={readOnly ? undefined : (id) => reply.current?.(id)}
      />
      {!readOnly && (
        <Composer
          key={room.id}
          room={room}
          directory={directory}
          reply={reply}
          onSent={setSentId}
        />
      )}
    </>
  );
}

type FeedProps = ChannelProps & {
  /** The message this window last posted; posting takes the reader to the bottom. */
  sentId: number | null;
  onReply?: (taskId: string) => void;
};

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The conversation. Stays pinned to the bottom while the user is there; otherwise new
 * messages wait behind a "Jump to latest" pill. Scrolling near the top loads older pages
 * and keeps the view where it was. New messages are read out politely.
 */
function MessageFeed({ room, directory, feed, sentId, onReply, messageActions }: FeedProps) {
  const now = useNow(60_000);
  const scroller = useRef<HTMLElement>(null);
  const atBottom = useRef(true);
  const fromBottom = useRef(0);
  const shown = useRef<{ roomId: string; first: number; last: number; ready: boolean } | null>(
    null,
  );
  const [pinned, setPinned] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const { messages, hasMore, loadOlder, loadingOlder, olderError } = feed;

  const scrollToBottom = (smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto",
    });
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    fromBottom.current = el.scrollHeight - el.scrollTop;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK_PX;
    atBottom.current = near;
    setPinned(near);
    if (near) setUnseen(0);
    if (el.scrollTop < LOAD_OLDER_PX && hasMore && !loadingOlder && !olderError) void loadOlder();
  };

  // After each change of the message list: keep the place on a prepend, follow the bottom
  // when pinned, count and announce what arrived while the user was reading up.
  useLayoutEffect(() => {
    const el = scroller.current;
    const first = messages[0]?.id ?? 0;
    const last = messages.at(-1)?.id ?? 0;
    const before = shown.current;
    const ready = el !== null && !feed.isLoading && !feed.isStale;
    shown.current = { roomId: room.id, first, last, ready };
    if (!el || !ready) return;

    if (!before?.ready || before.roomId !== room.id) {
      atBottom.current = true;
      setPinned(true);
      setUnseen(0);
      scrollToBottom();
    } else if (first < before.first && last === before.last) {
      el.scrollTop = el.scrollHeight - fromBottom.current;
    } else if (last > before.last) {
      const arrived = messages.filter((m) => m.id > before.last);
      const latest = arrived.filter((m) => m.sender !== "user").at(-1);
      if (latest) {
        const who = latest.sender === "system" ? "" : `${senderName(latest, directory)}: `;
        setAnnouncement(`${who}${latest.text.slice(0, 200)}`);
      }
      // Only this window's own post moves the reader (below); anything else waits.
      if (atBottom.current) scrollToBottom();
      else setUnseen((count) => count + arrived.length);
    }
    fromBottom.current = el.scrollHeight - el.scrollTop;
  });

  // After the list effect above, so a post that arrived as a frame first is not left unseen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per post
  useLayoutEffect(() => {
    if (sentId === null) return;
    atBottom.current = true;
    setPinned(true);
    setUnseen(0);
    scrollToBottom();
  }, [sentId]);

  // A panel opening beside the channel changes its width; stay at the bottom when there.
  const hasScroller = !feed.isLoading && !(feed.error && messages.length === 0);
  useEffect(() => {
    if (!hasScroller) return;
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasScroller]);

  if (feed.isLoading) {
    return (
      <div
        role="status"
        aria-label="Loading messages"
        className="flex flex-1 flex-col justify-end gap-5 px-6 py-4"
      >
        {["w-2/3", "w-1/2", "w-3/5"].map((width) => (
          <div key={width} className="flex gap-3">
            <Skeleton className="size-6 rounded-md" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className={cn("h-3", width)} />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (feed.error && messages.length === 0) {
    return (
      <ErrorState
        title="Couldn't load the conversation"
        description="Vataha didn't answer. Check that it is still running, then try again."
        details={feed.error.message}
        action={<Button onClick={() => void feed.refetch()}>Try again</Button>}
      />
    );
  }

  const blocks = groupMessages(messages, now);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <section
        ref={scroller}
        onScroll={onScroll}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable to scroll it from the keyboard
        tabIndex={0}
        aria-label={`Messages in ${room.name}`}
        aria-busy={feed.isStale || undefined}
        className={cn(
          // The view keeps its own place (pinned, or held on a prepend); the browser's scroll
          // anchoring would move it on a reflow and read as the user scrolling away.
          "min-h-0 flex-1 overflow-y-auto overscroll-contain py-3 [overflow-anchor:none] focus-visible:-outline-offset-2",
          feed.isStale && "opacity-60",
        )}
      >
        {messages.length === 0 ? (
          <EmptyState
            headline="No messages yet"
            description={
              directory.members.length > 0
                ? "Name a member with @ to wake its agent."
                : "Add a task from the members panel, then name its agent with @."
            }
          />
        ) : (
          <>
            <OlderMessages feed={feed} roomName={room.name} />
            {blocks.map((block) => {
              if (block.kind === "day") return <DayLine key={block.key} label={block.label} />;
              if (block.kind === "system") {
                return <SystemLine key={block.key} message={block.message} directory={directory} />;
              }
              return (
                <MessageGroup
                  key={block.key}
                  messages={block.messages}
                  onReply={onReply}
                  messageActions={messageActions}
                  room={room}
                  directory={directory}
                />
              );
            })}
          </>
        )}
      </section>
      {!pinned && messages.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-popover"
        >
          <ArrowDown />
          {unseen > 0 ? `${unseen} new · Jump to latest` : "Jump to latest"}
        </Button>
      )}
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="room-announcer">
        {announcement}
      </div>
    </div>
  );
}

function OlderMessages({ feed, roomName }: { feed: ChannelProps["feed"]; roomName: string }) {
  if (!feed.hasMore) {
    return (
      <p className="px-6 pt-2 pb-4 text-meta text-muted-foreground">
        This is the start of <bdi>{roomName}</bdi>.
      </p>
    );
  }
  return (
    <div className="flex justify-center px-6 pb-3">
      {feed.olderError ? (
        <p role="alert" className="flex items-center gap-2 text-meta text-muted-foreground">
          Couldn't load earlier messages.
          <Button variant="link" size="sm" onClick={() => void feed.loadOlder()}>
            Try again
          </Button>
        </p>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void feed.loadOlder()}
          aria-disabled={feed.loadingOlder || undefined}
          className="text-muted-foreground"
        >
          {feed.loadingOlder ? "Loading earlier messages…" : "Load earlier messages"}
        </Button>
      )}
    </div>
  );
}

function DayLine({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 px-6 py-2">
      <hr className="flex-1 border-border" />
      <span className="text-meta text-muted-foreground">{label}</span>
      <hr className="flex-1 border-border" />
    </div>
  );
}

/** Message text with members' mentions picked out; other text stays as written. */
function MessageText({ text, directory }: { text: string; directory: Directory }): ReactNode {
  return mentionSegments(text, directory.handles).map((segment, index) =>
    segment.mention ? (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reorder
        key={index}
        title={directory.byTaskId.get(segment.mention.taskId)?.task?.title}
        className="rounded-sm bg-accent px-0.5 font-medium text-foreground"
      >
        {segment.text}
      </span>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reorder
      <Fragment key={index}>{segment.text}</Fragment>
    ),
  );
}

/** A core notice (not woken, paused, could not be woken): centred and quiet. */
function SystemLine({ message, directory }: { message: RoomMessage; directory: Directory }) {
  return (
    <div
      className="flex justify-center px-6 py-1.5 focus:bg-surface-2"
      data-sender="system"
      data-message-id={message.id}
      tabIndex={-1}
    >
      <p className="max-w-xl text-center text-ui text-muted-foreground">
        <MessageText text={message.text} directory={directory} />
        <time dateTime={new Date(message.createdAt).toISOString()} className="sr-only">
          {" "}
          at {clock(message.createdAt)}
        </time>
      </p>
    </div>
  );
}

function MessageGroup({
  messages,
  messageActions,
  onReply,
  room,
  directory,
}: {
  messages: RoomMessage[];
  onReply: FeedProps["onReply"];
  messageActions: ChannelProps["messageActions"];
  room: RoomWithMembers;
  directory: Directory;
}) {
  const head = messages[0];
  if (!head) return null;
  const member = head.senderTaskId ? directory.byTaskId.get(head.senderTaskId) : undefined;
  const fromUser = head.sender === "user";
  return (
    <div className="flex flex-col py-1.5" data-sender={head.sender}>
      {messages.map((message, index) => (
        <div
          key={message.id}
          tabIndex={-1}
          data-message-id={message.id}
          className="group/msg relative flex gap-2 px-3 py-0.5 hover:bg-surface-2 focus:bg-surface-2 focus-visible:-outline-offset-2 md:gap-3 md:px-6"
        >
          <div className="flex w-6 shrink-0 justify-center pt-0.5">
            {index === 0 &&
              (fromUser ? (
                <UserMark />
              ) : (
                <MemberAvatar
                  member={member ?? { agent: null, handle: "?", name: "A removed agent" }}
                />
              ))}
          </div>
          {index > 0 && (
            <time
              dateTime={new Date(message.createdAt).toISOString()}
              className="absolute top-1 right-12 rounded-sm bg-surface-2 px-1 text-meta text-muted-foreground tabular-nums opacity-0 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100"
            >
              {clock(message.createdAt)}
            </time>
          )}
          <div className="min-w-0 flex-1">
            {index === 0 && (
              <div className="flex min-w-0 items-baseline gap-1.5 sm:gap-2">
                <Truncated className="max-w-[36%] shrink-0 font-semibold text-ui">
                  {senderName(head, directory)}
                </Truncated>
                {head.sender === "agent" && (
                  <Badge
                    variant="outline"
                    className="h-4 self-center px-1 text-label tracking-normal"
                  >
                    AI
                  </Badge>
                )}
                {member?.task && (
                  <Link
                    to={`/tasks/${member.task.id}`}
                    className="min-w-0 truncate text-meta text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    <Truncated>{member.task.title}</Truncated>
                  </Link>
                )}
                <time
                  dateTime={new Date(message.createdAt).toISOString()}
                  className="shrink-0 text-meta text-muted-foreground tabular-nums"
                >
                  {clock(message.createdAt)}
                </time>
                {onReply && member && head.sender === "agent" && (
                  <IconButton
                    label={`Reply to @${member.handle}`}
                    size="icon-sm"
                    className="ml-auto self-center"
                    onClick={() => onReply(member.taskId)}
                  >
                    <ReplyIcon />
                  </IconButton>
                )}
              </div>
            )}
            <p className="text-body break-words whitespace-pre-wrap">
              <MessageText text={message.text} directory={directory} />
            </p>
            <NamedLine message={message} room={room} />
          </div>
          {messageActions?.(message)}
        </div>
      ))}
    </div>
  );
}

/**
 * Who the message named and whether each has read it since. The core moves a member's
 * read mark when it wakes the member or the agent reads the room; it does not report wakes
 * themselves. A member who was not woken gets the core's own line ("… is done and was not
 * woken.") in the conversation.
 */
function NamedLine({ message, room }: { message: RoomMessage; room: RoomWithMembers }) {
  const named = namedMembers(message, room);
  if (named.length === 0) return null;
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
      {named.map((member) => (
        <span
          key={member.taskId}
          className="inline-flex items-center gap-1"
          data-read={member.hasRead || undefined}
        >
          {member.hasRead && <Check aria-hidden className="size-3 stroke-2 text-success" />}@
          {member.handle} {member.hasRead ? "has read it" : "hasn't read it yet"}
        </span>
      ))}
    </p>
  );
}
