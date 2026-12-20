import type { RoomWithMembers } from "@shared/contracts";
import { PauseIcon } from "lucide-react";
import { Link } from "react-router";
import { MemberAvatar } from "@/features/room/avatars";
import { type Directory, senderName, useDirectory } from "@/features/room/members";
import { isPauseNotice } from "@/features/room/messages";
import { useLatestRoomMessage } from "@/lib/room-messages";
import { relativeTime, useNow } from "@/lib/time";
import { Badge } from "@/ui/badge";
import { Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";

/** Newest room first. */
export function sortRooms(rooms: readonly RoomWithMembers[]): RoomWithMembers[] {
  return [...rooms].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * "Live · 2 working · 1 needs you"; "No members" or "Everyone is done" when naming anyone
 * would wake nobody. A paused room shows its Paused badge instead.
 */
export function liveSummary(directory: Directory): string {
  if (directory.members.length === 0) return "No members";
  if (directory.members.every((member) => member.task?.status === "done")) {
    return "Everyone is done";
  }
  const count = (status: string) =>
    directory.members.filter((member) => member.task?.status === status).length;
  const working = count("working");
  const needsYou = count("needs_you");
  return [
    "Live",
    working > 0 ? `${working} working` : null,
    needsYou > 0 ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The room's newest line, "Ada: …", or why there is none. When the newest line is the
 * core's own pause notice, the row already says why the room is paused.
 */
function LatestLine({ room, directory }: { room: RoomWithMembers; directory: Directory }) {
  const latest = useLatestRoomMessage(room.id);
  if (latest.isPending) return <Skeleton className="my-1 h-3 w-3/5" />;
  if (latest.isError) return <span>Couldn't load the latest message.</span>;
  const message = latest.message;
  if (!message) return <span>No messages yet</span>;
  if (isPauseNotice(room, message)) return null;
  const text = message.text.replace(/\s+/g, " ");
  if (message.sender === "system") return <span>{text}</span>;
  return (
    <span>
      <span className="text-foreground">
        <bdi>{senderName(message, directory)}</bdi>:
      </span>{" "}
      <bdi>{text}</bdi>
    </span>
  );
}

/**
 * Up to three avatars and "+N": at least three avatars wide, so names line up, and wider
 * with "+N" up to 7 rem.
 */
function MemberStack({ directory }: { directory: Directory }) {
  const shown = directory.members.slice(0, 3);
  const more = directory.members.length - shown.length;
  return (
    <span
      data-part="members"
      className="flex min-w-19 max-w-28 shrink-0 items-center gap-0.5 overflow-hidden"
      aria-hidden
    >
      {shown.map((member) => (
        <MemberAvatar key={member.taskId} member={member} size="sm" />
      ))}
      {more > 0 && (
        <Truncated className="ml-1 text-meta text-muted-foreground tabular-nums">+{more}</Truncated>
      )}
    </span>
  );
}

/** A row on the Rooms page: members, name, live or paused and why, the latest line. */
export function RoomRow({ room }: { room: RoomWithMembers }) {
  const directory = useDirectory(room);
  const latest = useLatestRoomMessage(room.id).message;
  const now = useNow();
  const names = directory.members.map((member) => member.name).join(", ");
  return (
    <li>
      <Link
        to={`/rooms/${room.id}`}
        className="flex items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:border-muted-foreground/40 hover:bg-surface-2"
      >
        <span className="pt-0.5">
          <MemberStack directory={directory} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <Truncated data-part="room-name" className="font-medium text-body">
              {room.name}
            </Truncated>
            {room.paused ? (
              <Badge variant="warning">
                <PauseIcon aria-hidden />
                Paused
              </Badge>
            ) : (
              <span className="shrink-0 text-meta text-muted-foreground">
                {liveSummary(directory)}
              </span>
            )}
            {latest && (
              <time
                dateTime={new Date(latest.createdAt).toISOString()}
                className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums"
              >
                {relativeTime(latest.createdAt, now)}
              </time>
            )}
          </span>
          {room.paused && room.pauseReason && (
            <Truncated className="text-ui text-warning-foreground">{room.pauseReason}</Truncated>
          )}
          <Truncated className="text-ui text-muted-foreground">
            <LatestLine room={room} directory={directory} />
          </Truncated>
          {names && <span className="sr-only">Members: {names}</span>}
        </span>
      </Link>
    </li>
  );
}

/** A row of the 240 px list beside a room: the name, a pause mark, the latest line. */
export function CompactRoomRow({ room, active }: { room: RoomWithMembers; active: boolean }) {
  const directory = useDirectory(room);
  return (
    <li>
      <Link
        to={`/rooms/${room.id}`}
        aria-current={active ? "page" : undefined}
        className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent aria-[current=page]:bg-accent"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Truncated className="font-medium text-ui">{room.name}</Truncated>
          {room.paused && (
            <>
              <PauseIcon aria-hidden className="size-3.5 shrink-0 stroke-2 text-warning" />
              <span className="sr-only">Paused</span>
            </>
          )}
        </span>
        <Truncated className="text-meta text-muted-foreground">
          <LatestLine room={room} directory={directory} />
        </Truncated>
      </Link>
    </li>
  );
}
