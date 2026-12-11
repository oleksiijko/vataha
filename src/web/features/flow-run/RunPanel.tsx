import type { FlowEvent, FlowRun, RoomWithMembers } from "@shared/contracts";
import { useEffect, useState } from "react";
import { Channel } from "@/features/room/Channel";
import { Composer } from "@/features/room/Composer";
import { useDirectory } from "@/features/room/members";
import { useRoom, useTask } from "@/lib/data";
import { useRoomMessages } from "@/lib/room-messages";
import { Button } from "@/ui/button";
import { EmptyState } from "@/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { eventSentence } from "../flows/replay";
export function RunPanel({
  run,
  events,
  at,
  onBlock,
  tab,
  onTab,
}: {
  run: FlowRun;
  events: FlowEvent[];
  at: number | null;
  onBlock: (id: string) => void;
  tab: string;
  onTab: (value: string) => void;
}) {
  const roomId = useTask(run.taskId).data?.roomId ?? undefined;
  const room = useRoom(roomId).data;
  const [show, setShow] = useState(50);
  const visible = events.filter((event) => at === null || event.createdAt <= at).toReversed();
  return (
    <Tabs value={tab} onValueChange={onTab} className="flex min-h-0 flex-1 flex-col gap-0">
      <TabsList className="m-3">
        <TabsTrigger value="timeline">Timeline</TabsTrigger>
        <TabsTrigger value="room">Room</TabsTrigger>
      </TabsList>
      <TabsContent value="timeline" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {visible.length ? (
          <ol className="grid gap-4 border-l border-border pl-4">
            {visible.slice(0, show).map((event) => {
              const blockId = "blockId" in event.data ? event.data.blockId : null;
              return (
                <li key={event.id} className="relative grid gap-1">
                  <span className="absolute -left-[21px] top-1.5 size-2 rounded-full border border-border bg-surface" />
                  {blockId ? (
                    <button
                      type="button"
                      className="text-left text-ui hover:underline"
                      onClick={() => onBlock(blockId)}
                    >
                      {eventSentence(event, run.snapshot)}
                    </button>
                  ) : (
                    <span className="text-ui">{eventSentence(event, run.snapshot)}</span>
                  )}
                  <time
                    className="text-meta text-muted-foreground"
                    dateTime={new Date(event.createdAt).toISOString()}
                  >
                    {new Date(event.createdAt).toLocaleTimeString()}
                  </time>
                  {event.kind === "block_finished" && (
                    <details className="text-meta text-muted-foreground">
                      <summary className="cursor-pointer">Summary</summary>
                      <p className="pt-2 whitespace-pre-wrap break-words">{event.data.summary}</p>
                    </details>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <EmptyState headline="No events yet" className="px-0 py-8" />
        )}
        {visible.length > show && (
          <Button
            variant="ghost"
            className="mt-3"
            onClick={() => setShow((current) => current + 50)}
          >
            Load earlier events
          </Button>
        )}
      </TabsContent>
      <TabsContent value="room" className="flex min-h-0 flex-1 flex-col">
        {room ? (
          <RunRoom key={room.id} room={room} at={at} />
        ) : (
          <EmptyState headline="Room not available" />
        )}
      </TabsContent>
    </Tabs>
  );
}
function RunRoom({ room, at }: { room: RoomWithMembers; at: number | null }) {
  const directory = useDirectory(room);
  const feed = useRoomMessages(room.id);
  const [sentId, setSentId] = useState<number | null>(null);
  useEffect(() => {
    if (
      at !== null &&
      feed.hasMore &&
      !feed.loadingOlder &&
      !feed.olderError &&
      (feed.messages[0]?.createdAt ?? Infinity) > at
    )
      void feed.loadOlder();
  }, [at, feed.hasMore, feed.loadingOlder, feed.olderError, feed.messages, feed.loadOlder]);
  return (
    <>
      <Channel
        room={room}
        directory={directory}
        feed={
          at === null
            ? feed
            : { ...feed, messages: feed.messages.filter((message) => message.createdAt <= at) }
        }
        sentId={sentId}
      />
      {at === null && <Composer room={room} directory={directory} onSent={setSentId} />}
    </>
  );
}
