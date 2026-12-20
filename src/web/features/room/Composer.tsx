import type { RoomWithMembers } from "@shared/contracts";
import { ROOM_MESSAGE_MAX } from "@shared/limits";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMessageDraft } from "@/features/task/message-draft";
import { api } from "@/lib/api";
import { reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { rememberMessage } from "@/lib/room-messages";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Hint } from "@/ui/help";
import { NameList } from "@/ui/identity";
import { floatingSurface } from "@/ui/layer";
import { Truncated } from "@/ui/layout";
import { StatusGlyph } from "@/ui/status";
import { MemberAvatar } from "./avatars";
import type { Directory, MemberInfo } from "./members";
import { activeMention, insertMention, matchMentions, mentionSegments } from "./mentions";

/** The composer grows to this height, then scrolls (about eight lines). */
const MAX_HEIGHT_PX = 184;

/**
 * The user posts as themselves. Typing "@" offers the members; picking one inserts its
 * handle, and naming a member wakes its agent (the core decides; a paused room wakes nobody).
 * Enter sends, Shift+Enter makes a new line.
 */
export function Composer({
  room,
  directory,
  onSent,
  reply,
}: {
  reply: RefObject<((taskId: string) => void) | null>;
  room: RoomWithMembers;
  directory: Directory;
  /** Called with the posted message's id once it is on screen. */
  onSent: (messageId: number) => void;
}) {
  const queryClient = useQueryClient();
  const listId = useId();
  const errorId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const buffer = useMessageDraft("room", room.id);
  const { text, saved, failure, update: setText } = buffer;
  const sending = buffer.pending === "send";
  const [caret, setCaret] = useState(text.length);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const pendingCaret = useRef<number | null>(null);

  const recipients = new Set(
    mentionSegments(text, directory.handles).flatMap((part) =>
      part.mention ? [part.mention.handle] : [],
    ),
  );
  useImperativeHandle(reply, () => (taskId) => {
    const handle = directory.handles.get(taskId);
    if (!handle) return;
    field.current?.focus();
    if (recipients.has(handle)) return;
    // A reply names the speaker only. Quoting their text here could wake other members.
    const next = sending ? `${text} @${handle} ` : `@${handle} ${text}`;
    setText(next);
    setCaret(next.length);
    pendingCaret.current = next.length;
  });

  const mention = focused ? activeMention(text, caret) : null;
  const options: MemberInfo[] = mention ? matchMentions(directory.members, mention.query) : [];
  const completing = mention !== null && dismissedAt !== mention.start;
  const listOpen = completing && options.length > 0;
  const activeIndex = Math.min(active, Math.max(options.length - 1, 0));

  // Grow with the text (every browser, not only those with `field-sizing`), and put the
  // caret after an inserted mention.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
    if (pendingCaret.current !== null) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const pick = (candidate: MemberInfo) => {
    if (!mention) return;
    const next = insertMention(text, mention, caret, candidate.handle);
    setText(next.text);
    setCaret(next.caret);
    pendingCaret.current = next.caret;
    setActive(0);
  };

  const length = [...text.trim()].length;
  const blocked =
    length === 0
      ? "Write a message first"
      : length > ROOM_MESSAGE_MAX
        ? `Shorten it to ${ROOM_MESSAGE_MAX.toLocaleString()} characters`
        : sending
          ? "Sending…"
          : undefined;

  const send = async () => {
    if (blocked || !buffer.begin("send")) return;
    const sent = text;
    let errorMessage: string | null = null;
    try {
      const message = await api.rooms.post(room.id, {
        text: sent.trim(),
        expectedRevision: room.revision,
      });
      rememberMessage(queryClient, message);
      onSent(message.id);
      const current = buffer.read().text;
      if (current.startsWith(sent)) {
        const rest = current.slice(sent.length).trimStart();
        setText(rest);
        setCaret(rest.length);
        pendingCaret.current = rest.length;
      }
    } catch (error) {
      errorMessage = describeFailure(error).message;
      await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
    } finally {
      buffer.finish(errorMessage);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (listOpen) {
      const step = (delta: number) => {
        event.preventDefault();
        setActive((activeIndex + delta + options.length) % options.length);
      };
      if (event.key === "ArrowDown") return step(1);
      if (event.key === "ArrowUp") return step(-1);
      const chosen = options[activeIndex];
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && chosen) {
        event.preventDefault();
        return pick(chosen);
      }
    }
    if (completing && event.key === "Escape" && mention) {
      event.preventDefault();
      event.stopPropagation();
      setDismissedAt(mention.start);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };

  const placeholder = room.paused
    ? "Message the room. While it's paused, nobody is woken."
    : directory.members.length > 0
      ? "Message the room. Type @ to name a member."
      : "Message the room";
  const over = length > ROOM_MESSAGE_MAX;
  const nearLimit = length > ROOM_MESSAGE_MAX * 0.9;

  return (
    <form onSubmit={onSubmit} className="shrink-0 px-4 pt-1 pb-4 md:px-6">
      <div className="relative">
        {completing && (
          <div
            className={cn(floatingSurface, "absolute bottom-full left-0 mb-2 w-96 max-w-full p-1")}
          >
            {room.paused && (
              <p className="px-2 pt-1 pb-1.5 text-meta text-warning-foreground">
                The room is paused: naming a member won't wake it.
              </p>
            )}
            {options.length > 0 ? (
              <div id={listId} role="listbox" aria-label="Members to name">
                {options.map((option, index) => (
                  <div
                    key={option.taskId}
                    id={`${listId}-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === activeIndex}
                    // Keep focus in the text field: pick on mouse down, before it blurs.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pick(option);
                    }}
                    onMouseMove={() => setActive(index)}
                    className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 aria-selected:bg-accent"
                  >
                    <MemberAvatar member={option} size="sm" />
                    <span className="shrink-0 font-medium text-ui">@{option.handle}</span>
                    <Truncated className="min-w-0 flex-1 text-meta text-muted-foreground">
                      <NameList parts={[option.agent ? option.name : null, option.task?.title]} />
                    </Truncated>
                    {option.task && (
                      <span className="flex shrink-0 items-center gap-1 text-meta text-muted-foreground">
                        <StatusGlyph
                          status={option.task.status}
                          attention={option.task.attention}
                          size={14}
                        />
                        {option.task.status === "done" ? "Done · won't wake" : null}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p role="status" className="px-2 py-1.5 text-meta text-muted-foreground">
                {directory.members.length === 0
                  ? "This room has no members yet. Add a task from the members panel."
                  : `No member is called @${mention?.query ?? ""}.`}
              </p>
            )}
          </div>
        )}
        <div className="flex items-end gap-1.5 rounded-xl border border-border bg-surface py-1.5 pr-1.5 pl-3 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25">
          <textarea
            ref={field}
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-label={`Message ${room.name}`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={listOpen}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen ? `${listId}-${activeIndex}` : undefined}
            aria-invalid={over || undefined}
            aria-describedby={failure ? errorId : undefined}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setActive(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            className="max-h-46 min-h-7 min-w-0 flex-1 resize-none bg-transparent py-1 text-body outline-none placeholder:text-muted-foreground focus-visible:outline-none"
          />
          <Hint label="About naming members" className="mb-2">
            Name a member with @ to wake its agent: it reads the room and may answer. A paused room
            wakes nobody.
          </Hint>
          <Button
            type="submit"
            aria-label="Send"
            aria-keyshortcuts="Enter"
            disabledReason={blocked}
          >
            {sending ? "Sending…" : "Send"} <ArrowUp aria-hidden />
          </Button>
        </div>
      </div>
      {recipients.size > 0 && (
        <p
          role="status"
          className="mt-1.5 max-h-12 overflow-y-auto text-meta text-muted-foreground [overflow-wrap:anywhere]"
        >
          Mentioned {Array.from(recipients, (handle) => `@${handle}`).join(", ")}
          {room.paused ? " · Paused, nobody wakes" : ""}
        </p>
      )}
      {!saved && (
        <p role="status" className="text-meta text-warning-foreground">
          Couldn't save this draft in the browser. Copy your text before reloading.
        </p>
      )}
      {(failure || nearLimit) && (
        <div className="mt-1.5 flex items-start justify-between gap-3 text-meta">
          {failure ? (
            <p id={errorId} role="alert" className="text-danger-foreground">
              Not sent: {failure}
            </p>
          ) : (
            <span />
          )}
          {nearLimit && (
            <span
              className={cn(
                "shrink-0 tabular-nums",
                over ? "text-danger-foreground" : "text-muted-foreground",
              )}
            >
              {length.toLocaleString()} / {ROOM_MESSAGE_MAX.toLocaleString()}
            </span>
          )}
        </div>
      )}
    </form>
  );
}
