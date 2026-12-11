import type { ConfigReview } from "@shared/config";
import type {
  Assembly,
  ItemOfKind,
  RoomWithMembers,
  SetupView,
  State,
  Task,
} from "@shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { readyToFinish } from "@/features/assembly/model";
import { ApiError, api } from "./api";
import { useConfigReviews, useStateQuery } from "./data";
import { upsertItems } from "./items";
import { subscribe, watch } from "./live";

/**
 * The Inbox: everything that waits for the user, in one list. The list and the sidebar
 * count are derived by the same function, so they never disagree.
 */

export type InboxGroup =
  | "requests"
  | "failed"
  | "approval"
  | "rooms"
  | "checks"
  | "proposals"
  | "integration"
  | "finish"
  | "config";

/** Most urgent first: an agent blocked mid-turn, then broken work, then decisions. */
export const INBOX_GROUPS: readonly { id: InboxGroup; label: string }[] = [
  { id: "requests", label: "Questions and permissions" },
  { id: "failed", label: "Failed or interrupted" },
  { id: "integration", label: "Integration needs you" },
  { id: "finish", label: "Ready to finish" },
  { id: "approval", label: "Waiting for approval" },
  { id: "rooms", label: "Paused rooms" },
  { id: "checks", label: "Checks failed" },
  { id: "proposals", label: "Setup proposals" },
  { id: "config", label: "Configuration changes to review" },
];

export type Proposal = ItemOfKind<"proposal">;

export type InboxEntry =
  | {
      kind: "assembly";
      key: string;
      group: "finish";
      task: Task;
      assembly: Assembly;
      since: number;
    }
  | { kind: "config"; key: string; group: "config"; review: ConfigReview; since: number }
  | { kind: "task"; key: string; group: InboxGroup; task: Task; since: number }
  /** A paused room with the tasks it holds; resuming the room releases all of them. */
  | {
      kind: "room";
      key: string;
      group: "rooms";
      room: RoomWithMembers;
      tasks: Task[];
      since: number;
    }
  | { kind: "proposal"; key: string; group: "proposals"; proposal: Proposal; since: number };

const GROUP_ORDER = new Map(INBOX_GROUPS.map((group, index) => [group.id, index]));

function taskGroup(task: Task): InboxGroup | null {
  if (task.attention?.kind === "landing" && task.status === "needs_you") return "integration";
  if (task.kind === "assembly") return null;
  if (task.status === "review") return task.checks?.status === "failed" ? "checks" : null;
  if (task.status !== "needs_you") return null;
  switch (task.attention?.kind) {
    case "failed":
    case "interrupted":
      return "failed";
    case "gate":
      return "approval";
    case "room_paused":
      return "rooms";
    default:
      // permission, question, and a needs_you the core reported without a reason.
      return "requests";
  }
}

/**
 * The inbox entries, grouped in `INBOX_GROUPS` order and, within a group, the one that has
 * waited longest first. Tasks held by a paused room fold into that room's entry.
 */
export function inboxEntries(
  state: Pick<State, "tasks" | "rooms"> & Partial<Pick<State, "assemblies">>,
  proposals: readonly Proposal[] = [],
  reviews: readonly ConfigReview[] = [],
): InboxEntry[] {
  const open = state.tasks.filter((task) => task.archivedAt === null);
  const pausedRooms = state.rooms.filter((room) => room.paused);
  const heldBy = new Map<string, RoomWithMembers>();
  for (const room of pausedRooms) {
    for (const member of room.members) heldBy.set(member.taskId, room);
  }

  const entries: InboxEntry[] = [];
  for (const assembly of state.assemblies ?? []) {
    const task = open.find((entry) => entry.id === assembly.taskId);
    if (task && task.status !== "done" && readyToFinish(assembly)) {
      entries.push({
        kind: "assembly",
        key: `finish:${task.id}`,
        group: "finish",
        task,
        assembly,
        since: assembly.updatedAt,
      });
    }
  }
  const held = new Map<string, Task[]>();
  for (const task of open) {
    const group = taskGroup(task);
    if (!group) continue;
    const room = group === "rooms" ? heldBy.get(task.id) : undefined;
    if (room) {
      held.set(room.id, [...(held.get(room.id) ?? []), task]);
      continue;
    }
    entries.push({ kind: "task", key: `task:${task.id}`, group, task, since: task.updatedAt });
  }
  for (const room of pausedRooms) {
    const tasks = held.get(room.id) ?? [];
    const since = Math.max(room.createdAt, ...tasks.map((task) => task.updatedAt));
    entries.push({ kind: "room", key: `room:${room.id}`, group: "rooms", room, tasks, since });
  }
  for (const proposal of proposals) {
    if (proposal.status !== "pending") continue;
    entries.push({
      kind: "proposal",
      key: `proposal:${proposal.proposalId}`,
      group: "proposals",
      proposal,
      since: proposal.createdAt,
    });
  }
  for (const review of reviews)
    entries.push({
      kind: "config",
      key: `config:${review.projectId}`,
      group: "config",
      review,
      since: 0,
    });
  return entries.sort(
    (a, b) =>
      (GROUP_ORDER.get(a.group) ?? 0) - (GROUP_ORDER.get(b.group) ?? 0) ||
      a.since - b.since ||
      a.key.localeCompare(b.key),
  );
}

// ─── Setup proposals ─────────────────────────────────────────────────────────────────────

const SETUP_KEY = ["inbox", "setup"] as const;

/** The setup chat, or null when this core has no setup chat (its route answers 404). */
async function loadSetup(signal: AbortSignal): Promise<SetupView | null> {
  try {
    return await api.setup.get(signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

const isPendingProposal = (item: SetupView["items"][number]): item is Proposal =>
  item.kind === "proposal" && item.status === "pending";

/**
 * Pending proposals of the setup chat, kept current: the setup session is watched, and a
 * proposal from a session not known yet (the chat started after this loaded) refetches.
 */
export function useSetupProposals() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: SETUP_KEY,
    queryFn: ({ signal }) => loadSetup(signal),
    // The setup session may start while this page is open elsewhere; look again on mount.
    staleTime: 0,
  });
  const sessionId = query.data?.session?.id ?? null;

  useEffect(() => (sessionId ? watch(sessionId) : undefined), [sessionId]);
  useEffect(
    () =>
      subscribe((frame) => {
        if (frame.t !== "item.upsert" || frame.item.kind !== "proposal") return;
        if (frame.item.sessionId !== sessionId) {
          void client.invalidateQueries({ queryKey: SETUP_KEY });
          return;
        }
        const item = frame.item;
        client.setQueryData<SetupView | null>(SETUP_KEY, (view) =>
          view ? { ...view, items: upsertItems(view.items, [item]) } : view,
        );
      }),
    [client, sessionId],
  );

  const proposals = useMemo(
    () => (query.data?.items ?? []).filter(isPendingProposal),
    [query.data],
  );
  return { proposals, error: query.error, refetch: query.refetch };
}

/** Everything the Inbox lists; `isPending` and `error` are those of the app state. */
export function useInbox() {
  const state = useStateQuery();
  const setup = useSetupProposals();
  const reviews = useConfigReviews();
  const entries = useMemo(
    () => (state.data ? inboxEntries(state.data, setup.proposals, reviews.data) : []),
    [state.data, setup.proposals, reviews.data],
  );
  return { entries, state, setup, reviews };
}

/** The sidebar badge and the tab-title count: how many Inbox entries wait for the user. */
export function useInboxCount(): number {
  return useInbox().entries.length;
}
