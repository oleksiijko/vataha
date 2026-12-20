import type { FlowEvent, FlowHandoff, FlowRun, RoomWithMembers } from "@shared/contracts";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Channel } from "@/features/room/Channel";
import { useDirectory } from "@/features/room/members";
import { useRoom, useTask } from "@/lib/data";
import { useRoomMessages } from "@/lib/room-messages";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { EmptyState } from "@/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { eventSentence } from "../flows/replay";

export function ResultFields({ data }: { data: FlowHandoff["data"] }) {
  if (!data || !Object.keys(data).length) return null;
  return (
    <div className="mt-2 rounded-md border border-border p-2 text-ui [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Output</span>
        <CopyButton label="Copy output as JSON" text={JSON.stringify(data, null, 2)} />
      </div>
      <dl className="grid gap-1">
        {Object.entries(data).map(([field, value]) => (
          <div key={field} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
            <dt className="font-mono text-meta text-muted-foreground">{field}</dt>
            <dd className="whitespace-pre-wrap text-foreground">
              {value === "" ? '""' : String(value)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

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
  const brief = run.state.roomBrief;
  const [show, setShow] = useState(50);
  const usage = Object.values(run.state.reportedUsage ?? {});
  const tokens = usage.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const outputs = new Map(
    run.state.handoffs
      .filter((h) => h.taskId && h.data && (at === null || h.at <= at))
      .map((h) => [h.taskId, h.data]),
  );
  const visible = events.filter((event) => at === null || event.createdAt <= at).toReversed();
  return (
    <Tabs value={tab} onValueChange={onTab} className="flex min-h-0 flex-1 flex-col gap-0">
      {at === null && (usage.length > 0 || run.state.budgetLimit) && (
        <div className="grid gap-1 border-b border-border p-3 text-meta text-muted-foreground">
          <span>
            {usage.length
              ? `${tokens.toLocaleString()} reported tokens${usage.includes(null) ? " · incomplete usage" : ""}`
              : "No token usage reported"}
            {run.state.budgetLimit?.maxTokens
              ? ` / ${run.state.budgetLimit.maxTokens.toLocaleString()} limit`
              : ""}
          </span>
          {run.state.budgetLimit?.maxMinutes && (
            <span>
              Time limit: {Number(run.state.budgetLimit.maxMinutes.toFixed(2))} min from start
            </span>
          )}
        </div>
      )}
      <TabsList className="m-3">
        <TabsTrigger value="timeline">Timeline</TabsTrigger>
        <TabsTrigger value="room">Room</TabsTrigger>
      </TabsList>
      <TabsContent value="timeline" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {brief && (
          <details className="mb-3 rounded-md border border-border p-2 text-ui [overflow-wrap:anywhere]">
            <summary className="cursor-pointer font-medium">
              Room context · {brief.messageIds.length}
            </summary>
            <blockquote className="my-2 whitespace-pre-wrap">{brief.text}</blockquote>
            <Link className="underline underline-offset-4" to={`/rooms/${brief.roomId}`}>
              Open source room
            </Link>
          </details>
        )}
        {visible.length ? (
          <ol className="grid gap-4 border-l border-border pl-4">
            {visible.slice(0, show).map((event) => {
              const blockId = "blockId" in event.data ? event.data.blockId : null;
              const note =
                event.kind === "changes_requested" || event.kind === "approved"
                  ? event.data.note
                  : null;
              return (
                <li key={event.id} className="relative grid min-w-0 gap-1 [overflow-wrap:anywhere]">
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
                      <p className="pt-2 whitespace-pre-wrap">{event.data.summary}</p>
                      <ResultFields data={outputs.get(event.data.taskId)} />
                    </details>
                  )}
                  {note && (
                    <details className="text-meta text-muted-foreground">
                      <summary className="cursor-pointer">Review note</summary>
                      <p className="pt-2 whitespace-pre-wrap">{note}</p>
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
      <Button size="sm" className="mx-3 mb-2 self-start" variant="outline" asChild>
        <Link to={`/rooms/${room.id}`}>Open full room</Link>
      </Button>
      <Channel
        room={room}
        directory={directory}
        feed={
          at === null
            ? feed
            : { ...feed, messages: feed.messages.filter((message) => message.createdAt <= at) }
        }
        readOnly={at !== null}
      />
    </>
  );
}
