import { useParams } from "react-router";
import { useRoom } from "@/lib/data";
import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";

/** One room's channel. Placeholder until the feature lands. */
export function RoomPage() {
  const { roomId } = useParams();
  const room = useRoom(roomId).data;
  return (
    <>
      <PageHeader title={room?.name ?? "Room"} />
      <EmptyState headline={room ? "No messages yet" : "Room not found"} />
    </>
  );
}
