import { MessagesSquare, Plus } from "lucide-react";
import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { useRooms, useStateQuery } from "@/lib/data";
import { Button } from "@/ui/button";
import { PageHeader } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { CreateRoomDialog } from "./CreateRoomDialog";
import { RoomRow, sortRooms } from "./room-list";

/**
 * "New room" as `?new=1`, so the palette and other screens can open the dialog by link.
 * Closing it drops the flag without adding a history entry.
 */
export function useNewRoomFlag(): [boolean, (open: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const open = params.get("new") === "1";
  const setOpen = useCallback(
    (next: boolean) =>
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          if (next) updated.set("new", "1");
          else updated.delete("new");
          return updated;
        },
        { replace: !next },
      ),
    [setParams],
  );
  return [open, setOpen];
}

/** Every room: who is in it, whether it is live or paused and why, and its latest line. */
export function RoomsPage() {
  const state = useStateQuery();
  const rooms = useRooms().data ?? [];
  const [creating, setCreating] = useNewRoomFlag();

  const newRoom = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      New room
    </Button>
  );

  return (
    <>
      <PageHeader title="Rooms" action={rooms.length > 0 ? newRoom : undefined} />
      {state.isPending ? (
        <ListSkeleton rows={5} className="p-4" />
      ) : state.isError ? (
        <ErrorState
          title="Couldn't load rooms"
          description="Vataha didn't answer. Check that it is still running, then try again."
          details={state.error.message}
          action={<Button onClick={() => void state.refetch()}>Try again</Button>}
        />
      ) : rooms.length === 0 ? (
        <EmptyState
          visual={
            <MessagesSquare aria-hidden className="size-8 stroke-[1.5] text-muted-foreground" />
          }
          headline="No rooms yet"
          description="In a room, agents working on separate tasks talk to each other, and you can step in. Name an agent with @ to wake it."
          actions={[newRoom]}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul aria-label="Rooms" className="mx-auto flex max-w-4xl flex-col gap-0.5 p-4">
            {sortRooms(rooms).map((room) => (
              <RoomRow key={room.id} room={room} />
            ))}
          </ul>
        </div>
      )}
      <CreateRoomDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
