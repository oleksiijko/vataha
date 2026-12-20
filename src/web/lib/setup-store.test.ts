import { describe, expect, test } from "bun:test";
import type { SetupView, Turn } from "@shared/contracts";
import { itemFactory } from "../app/preview/sample-transcript";
import { foldSetupFrame, mergeSetupView } from "./setup-store";

const item = itemFactory(100_000);
const message = item("agent_message", { text: "Choose" });
const view: SetupView = {
  session: {
    id: message.sessionId,
    kind: "setup",
    taskId: null,
    engineId: "fake",
    engineSessionId: null,
    cwd: "/setup",
    createdAt: 1,
  },
  items: [message],
  hasMore: false,
  turn: null,
};
const running: Turn = {
  id: "trn000000001",
  sessionId: message.sessionId,
  origin: "user",
  status: "running",
  stopReason: null,
  wakeDepth: 0,
  usage: null,
  startedAt: 2,
  endedAt: null,
};

describe("setup snapshots and live frames", () => {
  test("a late snapshot preserves streamed text without appending it twice", () => {
    const streamed = foldSetupFrame(view, {
      t: "item.delta",
      sessionId: message.sessionId,
      itemId: message.id,
      delta: " a project.",
    });
    expect(mergeSetupView(streamed, view).items[0]).toMatchObject({ text: "Choose a project." });
    expect(mergeSetupView(streamed, streamed).items).toEqual(streamed.items);
  });

  test("a reset replaces all pages and ignores frames from the old session", () => {
    const reset: SetupView = { ...view, session: null, items: [] };
    expect(mergeSetupView(view, reset)).toEqual(reset);
    expect(foldSetupFrame(reset, { t: "item.upsert", item: message })).toBe(reset);
    const next: SetupView = {
      ...view,
      session: view.session ? { ...view.session, id: "ses000000002" } : null,
      items: [],
    };
    expect(foldSetupFrame(next, { t: "turn.updated", turn: running })).toBe(next);
    expect(foldSetupFrame(next, { t: "item.upsert", item: message })).toBe(next);
  });

  test("completed turns and answered plans cannot regress to pending snapshots", () => {
    const proposal = item("proposal", {
      revision: 0,
      proposalId: "prp000000001",
      summary: "Create a room",
      status: "pending",
      breakDown: null,
      results: [],
      items: [{ op: "create_room", ref: "room", name: "Review", tasks: [] }],
    });
    const pending: SetupView = { ...view, items: [proposal], turn: running };
    const revised = { ...proposal, revision: 2, updatedAt: 0, summary: "Newer revision" };
    const revisionView = { ...pending, items: [revised] };
    expect(foldSetupFrame(revisionView, { t: "item.upsert", item: proposal }).items[0]).toEqual(
      revised,
    );
    expect(mergeSetupView(revisionView, pending).items[0]).toEqual(revised);
    const current: SetupView = {
      ...pending,
      items: [{ ...proposal, status: "dismissed" }],
      turn: { ...running, status: "completed", endedAt: 5, stopReason: "end_turn" },
    };
    expect(mergeSetupView(current, pending)).toMatchObject({
      items: [{ status: "dismissed" }],
      turn: { status: "completed" },
    });
    const newer = { ...running, id: "trn000000002", startedAt: 10 };
    expect(mergeSetupView(current, { ...pending, turn: newer }).turn).toEqual(newer);
  });

  test("accepted queued messages and loaded history survive a newest-page refresh", () => {
    const queued = item("user_message", { text: "Next", queued: true });
    const current: SetupView = { ...view, items: [message, { ...queued, queued: false }] };
    const incoming: SetupView = { ...view, items: [queued], hasMore: true };
    expect(mergeSetupView(current, incoming)).toMatchObject({
      items: [message, { queued: false }],
      hasMore: false,
    });
  });
});
