import { type RoomMessage, roomMessageSchema } from "@shared/contracts";
import { FLOW_BRIEF_MAX_MESSAGES } from "@shared/limits";
import {
  Ellipsis,
  ListPlus,
  Pin,
  PinOff,
  Search,
  Square,
  SquareCheck,
  Workflow,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { openQuotedTask } from "@/app/dialog-store";
import { RunFlowDialog } from "@/features/flows/RunFlowDialog";
import type { useRoomMessages } from "@/lib/room-messages";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { type Directory, senderName } from "./members";

type Feed = ReturnType<typeof useRoomMessages>;

// A key per message lets two tabs change different pins without replacing each other's list.
function readPins(prefix: string) {
  const ids = new Set<number>();
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const id = roomMessageSchema.shape.id.safeParse(Number(key.slice(prefix.length)));
      if (id.success) ids.add(id.data);
    }
  } catch {
    // Storage may be disabled. Pinning will explain the in-memory fallback.
  }
  return ids;
}

export function useRoomHistory(roomId: string, feed: Feed, directory: Directory) {
  const prefix = `vataha.room.pin.${roomId}.`;
  const [pins, setPins] = useState(() => readPins(prefix));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) setPins(readPins(prefix));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [prefix]);
  const [mode, setMode] = useState<"search" | "pinned" | "flow" | null>(null);
  const [brief, setBrief] = useState<RoomMessage[]>([]);
  const target = useRef<number | null>(null);

  function togglePin(id: number) {
    const next = new Set(pins);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPins(next);
    try {
      if (next.has(id)) localStorage.setItem(prefix + id, "1");
      else localStorage.removeItem(prefix + id);
    } catch {
      toast.error("Couldn’t save pins on this device. Changes last until you leave this room.");
    }
  }

  function actions(message: RoomMessage) {
    const pinned = pins.has(message.id);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            size="icon-sm"
            label="Message actions"
            className={
              pinned
                ? "text-foreground"
                : "[@media(hover:hover)]:opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
            }
          >
            {pinned ? <Pin /> : <Ellipsis />}
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => togglePin(message.id)}>
            {pinned ? <PinOff /> : <Pin />}
            {pinned ? "Unpin" : "Pin on this device"}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              openQuotedTask({
                id: `new-task.room.${message.roomId}.${message.id}`,
                text: message.text,
                instruction: "Review this room message and suggest next steps.",
              })
            }
          >
            <ListPlus />
            Create task from message
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setBrief([message])}>
            <Workflow />
            Run flow from message…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const controls = (
    <>
      {feed.messages.length > 0 && (
        <IconButton label="Select messages for a flow" onClick={() => setMode("flow")}>
          <Workflow />
        </IconButton>
      )}
      {pins.size > 0 && (
        <IconButton label="Pinned messages" onClick={() => setMode("pinned")}>
          <Pin />
        </IconButton>
      )}
      <IconButton label="Search room" onClick={() => setMode("search")}>
        <Search />
      </IconButton>
      <Dialog
        open={mode !== null}
        onOpenChange={(open) => {
          if (!open) setMode(null);
        }}
      >
        <DialogContent
          className="max-w-xl"
          onCloseAutoFocus={(event) => {
            if (target.current === null) return;
            const row = document.querySelector<HTMLElement>(
              `[data-message-id="${target.current}"]`,
            );
            target.current = null;
            if (!row) return;
            event.preventDefault();
            row.focus({ preventScroll: true });
            row.scrollIntoView({ block: "center" });
          }}
        >
          <DialogHeader>
            <DialogTitle>Room history</DialogTitle>
            <DialogDescription className="sr-only">
              Find a message and open it in the room.
            </DialogDescription>
          </DialogHeader>
          {mode && (
            <Results
              feed={feed}
              directory={directory}
              pins={pins}
              pinned={mode === "pinned"}
              startSelecting={mode === "flow"}
              onRun={setBrief}
              onToggle={() => setMode(mode === "pinned" ? "search" : "pinned")}
              onChoose={(id) => {
                target.current = id;
                setMode(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {brief.length > 0 && (
        <RunFlowDialog
          open
          messages={brief}
          onOpenChange={(open) => {
            if (!open) setBrief([]);
          }}
        />
      )}
    </>
  );
  return { controls, actions };
}

const PAGE_SIZE = 25;

function Results({
  feed,
  directory,
  pins,
  pinned,
  startSelecting,
  onToggle,
  onChoose,
  onRun,
}: {
  feed: Feed;
  directory: Directory;
  pins: ReadonlySet<number>;
  pinned: boolean;
  startSelecting: boolean;
  onToggle: () => void;
  onChoose: (id: number) => void;
  onRun: (messages: RoomMessage[]) => void;
}) {
  const [selected, setSelected] = useState<RoomMessage[] | null>(startSelecting ? [] : null);
  const [text, setText] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const query = text.trim().toLowerCase();
  const results = feed.messages
    .filter(
      (m) =>
        (!pinned || pins.has(m.id)) &&
        (!query ||
          m.text.toLowerCase().includes(query) ||
          senderName(m, directory).toLowerCase().includes(query)),
    )
    .reverse();
  const { hasMore, loadOlder, loadingOlder, olderError } = feed;
  const hasEarlier =
    hasMore && (!pinned || feed.messages.filter((m) => pins.has(m.id)).length < pins.size);
  const needMore = hasEarlier && results.length < limit;
  useEffect(() => {
    if (!needMore || loadingOlder || olderError) return;
    const delay = window.setTimeout(() => void loadOlder(), 150);
    return () => window.clearTimeout(delay);
  }, [needMore, loadingOlder, olderError, loadOlder]);
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <Input
          type="search"
          aria-label="Find messages"
          placeholder="Search messages or people"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setLimit(PAGE_SIZE);
          }}
        />
        <Button
          variant="outline"
          size="sm"
          aria-pressed={pinned}
          className="aria-pressed:bg-surface-2 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-ring"
          onClick={() => {
            onToggle();
            setLimit(PAGE_SIZE);
          }}
        >
          <Pin />
          Pinned
        </Button>
      </div>
      <div className="max-h-[52dvh] min-h-20 overflow-y-auto">
        {results.slice(0, limit).map((message) => {
          const start = Math.max(0, message.text.toLowerCase().indexOf(query) - 48);
          const included = selected?.some((item) => item.id === message.id);
          return (
            <button
              type="button"
              className="block min-h-11 w-full rounded-md px-3 py-2 text-left text-ui hover:bg-surface-2 focus-visible:-outline-offset-2 aria-pressed:bg-surface-2 disabled:opacity-50"
              key={message.id}
              aria-pressed={included}
              disabled={!included && selected?.length === FLOW_BRIEF_MAX_MESSAGES}
              onClick={() => {
                if (!selected) return onChoose(message.id);
                setSelected(
                  included
                    ? selected.filter((item) => item.id !== message.id)
                    : [...selected, message],
                );
              }}
            >
              <span className="flex items-center gap-2 text-meta text-muted-foreground">
                {selected &&
                  (included ? (
                    <SquareCheck className="size-4 shrink-0 text-foreground" aria-hidden />
                  ) : (
                    <Square className="size-4 shrink-0" aria-hidden />
                  ))}
                {pins.has(message.id) && <Pin className="size-3 shrink-0" aria-hidden />}
                <span className="truncate font-medium text-foreground">
                  {senderName(message, directory)}
                </span>
                <span className="ml-auto shrink-0">
                  {new Date(message.createdAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              </span>
              <span className="line-clamp-3 [overflow-wrap:anywhere]">
                {start > 0 ? "…" : ""}
                {message.text.slice(start, start + 300)}
              </span>
            </button>
          );
        })}
        {feed.error || olderError ? (
          <div role="alert" className="p-2 text-ui">
            Couldn’t load messages.{" "}
            <Button variant="link" onClick={() => void (olderError ? loadOlder() : feed.refetch())}>
              Try again
            </Button>
          </div>
        ) : feed.isLoading || needMore ? (
          <p className="p-3 text-ui text-muted-foreground" role="status">
            Searching messages…
          </p>
        ) : results.length === 0 ? (
          <p role="status" className="p-3 text-ui text-muted-foreground">
            {pinned && !pins.size ? "No pinned messages" : "No matching messages"}
          </p>
        ) : (
          (results.length > limit || hasEarlier) && (
            <Button variant="ghost" onClick={() => setLimit(limit + PAGE_SIZE)}>
              Show more
            </Button>
          )
        )}
      </div>
      {selected ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={() => setSelected(null)}>
            Cancel
          </Button>
          <Button
            disabled={!selected.length}
            onClick={() => onRun([...selected].sort((a, b) => a.id - b.id))}
          >
            Choose flow · {selected.length}/{FLOW_BRIEF_MAX_MESSAGES}
          </Button>
        </div>
      ) : (
        results.length > 0 && (
          <Button variant="outline" onClick={() => setSelected([])}>
            <Workflow /> Select messages for a flow
          </Button>
        )
      )}
    </>
  );
}
