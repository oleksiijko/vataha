import type { RoomWithMembers } from "@shared/contracts";
import { PanelRightClose, PanelRightOpen, Pause, Play, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { CreateRoomDialog } from "@/features/rooms/CreateRoomDialog";
import { useNewRoomFlag } from "@/features/rooms/RoomsPage";
import { CompactRoomRow, sortRooms } from "@/features/rooms/room-list";
import { api } from "@/lib/api";
import {
  applyLocally,
  queryClient,
  reloadAfterConflict,
  STATE_KEY,
  useRoom,
  useRooms,
  useStateQuery,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useMediaQuery } from "@/lib/media";
import { useRoomMessages } from "@/lib/room-messages";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { PageHeader } from "@/ui/layout";
import { Sheet, SheetContent, SheetTitle } from "@/ui/sheet";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { Channel } from "./Channel";
import { MembersPanel } from "./MembersPanel";
import { useDirectory } from "./members";
import { pausedItself } from "./messages";
import { useRoomHistory } from "./RoomHistory";

const MEMBERS_KEY = "vataha.room.members";

/** The members panel's last state; open by default where there is room for it. */
function useMembersPanel(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(MEMBERS_KEY);
      if (saved !== null) return saved === "1";
    } catch {
      // Storage can be blocked; fall back to the window width.
    }
    return window.matchMedia("(min-width: 1280px)").matches;
  });
  const toggle = () =>
    setOpen((current) => {
      try {
        localStorage.setItem(MEMBERS_KEY, current ? "0" : "1");
      } catch {
        // The choice then lasts until the page is closed.
      }
      return !current;
    });
  return [open, toggle];
}

/** The room list beside the channel, the channel, and the members panel. */
export function RoomPage() {
  const { roomId } = useParams();
  const state = useStateQuery();
  const room = useRoom(roomId).data ?? null;
  const rooms = useRooms().data ?? [];
  const [creating, setCreating] = useNewRoomFlag();

  return (
    // Below md (a phone) the room list gives its width to the conversation; the sidebar's
    // Rooms link is one tap away. The members panel opens over the conversation there.
    <div className="relative flex min-h-0 flex-1">
      <nav
        aria-label="Rooms"
        className="flex w-60 shrink-0 flex-col border-r border-border max-md:hidden"
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border pr-3 pl-4">
          <Link to="/rooms" className="text-title-sm hover:underline underline-offset-4">
            Rooms
          </Link>
          <IconButton label="New room" size="icon-sm" onClick={() => setCreating(true)}>
            <Plus />
          </IconButton>
        </div>
        {state.isPending ? (
          <ListSkeleton rows={4} withLeading={false} className="p-2" />
        ) : (
          <ul className="min-h-0 flex-1 overflow-y-auto p-2">
            {sortRooms(rooms).map((r) => (
              <CompactRoomRow key={r.id} room={r} active={r.id === roomId} />
            ))}
          </ul>
        )}
      </nav>
      {state.isPending ? (
        <div className="flex flex-1 flex-col">
          <PageHeader title="Room" />
          <ListSkeleton rows={6} className="p-6" />
        </div>
      ) : state.isError ? (
        <ErrorState
          title="Couldn't load the room"
          description="Vataha didn't answer. Check that it is still running, then try again."
          details={state.error.message}
          action={<Button onClick={() => void state.refetch()}>Try again</Button>}
        />
      ) : room ? (
        <RoomView
          key={room.id}
          room={room}
          goal={
            state.data?.tasks.find((task) => task.kind === "flow" && task.roomId === room.id)
              ?.prompt
          }
        />
      ) : (
        <div className="flex flex-1 flex-col">
          <PageHeader title="Room" />
          <EmptyState
            headline="Room not found"
            description="It may have been deleted, or the link is wrong."
            actions={[
              <Button key="rooms" asChild>
                <Link to="/rooms">See all rooms</Link>
              </Button>,
            ]}
          />
        </div>
      )}
      <CreateRoomDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function RoomView({ room, goal }: { room: RoomWithMembers; goal: string | undefined }) {
  const directory = useDirectory(room);
  const feed = useRoomMessages(room.id);
  const history = useRoomHistory(room.id, feed, directory);
  const wide = useMediaQuery("(min-width: 1280px)");
  const [desktopMembersOpen, toggleDesktopMembers] = useMembersPanel();
  const [mobileMembersOpen, setMobileMembersOpen] = useState(false);
  const membersOpen = wide ? desktopMembersOpen : mobileMembersOpen;
  const toggleMembers = wide ? toggleDesktopMembers : () => setMobileMembersOpen((open) => !open);
  useEffect(() => {
    if (wide) setMobileMembersOpen(false);
  }, [wide]);
  const guard = useGuardedAction();
  const busy = guard.busy;
  const [failure, setFailure] = useState<string | null>(null);

  const setPaused = async (paused: boolean) => {
    await guard.run(
      async () => {
        setFailure(null);
        const next = paused
          ? await api.rooms.pause(room.id, { expectedRevision: room.revision })
          : await api.rooms.resume(room.id, room.revision);
        applyLocally({ t: "room.updated", room: next });
      },
      async (error) => {
        setFailure(describeFailure(error).message);
        await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
      },
    );
  };

  return (
    <>
      <section aria-labelledby="room-title" className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          title={<span id="room-title">{room.name}</span>}
          action={
            <>
              {history.controls}
              <IconButton
                label={room.paused ? "Resume the room" : "Pause the room"}
                disabledReason={busy ? (room.paused ? "Resuming…" : "Pausing…") : undefined}
                onClick={() => void setPaused(!room.paused)}
              >
                {room.paused ? <Play /> : <Pause />}
              </IconButton>
              <IconButton
                label={membersOpen ? "Hide members" : "Show members"}
                aria-pressed={membersOpen}
                onClick={toggleMembers}
              >
                {membersOpen ? <PanelRightClose /> : <PanelRightOpen />}
              </IconButton>
            </>
          }
        />
        {goal && (
          <details className="group/goal max-h-[25dvh] shrink-0 overflow-y-auto border-b border-border bg-surface-2 px-4 text-ui md:px-6">
            <summary className="cursor-pointer truncate py-2 text-muted-foreground focus-visible:-outline-offset-2">
              <span className="mr-2 font-medium text-foreground">Flow goal</span>
              <span className="group-open/goal:hidden">{goal.slice(0, 240)}</span>
            </summary>
            <p className="pb-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{goal}</p>
          </details>
        )}
        {room.paused && (
          <PauseBanner room={room} resuming={busy} onResume={() => void setPaused(false)} />
        )}
        {failure && (
          <div
            role="alert"
            className="flex items-center gap-3 border-b border-border bg-danger-tint px-6 py-2 text-ui text-danger-foreground"
          >
            <span className="min-w-0 flex-1">{failure}</span>
            <IconButton label="Dismiss" size="icon-sm" onClick={() => setFailure(null)}>
              <X />
            </IconButton>
          </div>
        )}
        <Channel room={room} directory={directory} feed={feed} messageActions={history.actions} />
      </section>
      {wide ? (
        membersOpen && <MembersPanel room={room} directory={directory} />
      ) : (
        <Sheet open={mobileMembersOpen} onOpenChange={setMobileMembersOpen}>
          <SheetContent
            className="gap-0 overflow-hidden p-0"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
            }}
          >
            <SheetTitle className="sr-only">Room members</SheetTitle>
            <MembersPanel room={room} directory={directory} />
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/**
 * Why the room is paused and what resuming does. The core posts "Room paused: <reason> …"
 * when it stops the room itself, so that line tells a limit apart from someone's pause.
 */
function PauseBanner({
  room,
  resuming,
  onResume,
}: {
  room: RoomWithMembers;
  resuming: boolean;
  onResume: () => void;
}) {
  const byItself = pausedItself(room);
  return (
    <div
      data-testid="pause-banner"
      className="flex items-start gap-3 border-b border-border bg-warning-tint px-6 py-3"
    >
      <Pause aria-hidden className="mt-0.5 size-4 shrink-0 stroke-2 text-warning-foreground" />
      <div className="min-w-0 flex-1 text-ui">
        <p className="font-medium text-foreground">
          {byItself ? "The room paused itself" : "The room is paused"}
        </p>
        <p className="text-foreground/80">
          {room.pauseReason && <>{room.pauseReason} </>}
          {byItself
            ? "Resuming lets the agents wake each other again, with the count starting from zero."
            : "Messages still arrive, but naming a member wakes nobody until you resume."}
        </p>
      </div>
      <Button onClick={onResume} disabled={resuming} className="shrink-0">
        <Play />
        {resuming ? "Resuming…" : "Resume"}
      </Button>
    </div>
  );
}
