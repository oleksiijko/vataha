import { expect, test } from "bun:test";
import { proposalItemSchema, type SetupResult } from "@shared/contracts";
import { proposalHref, selectedItems } from "./proposals";

const proposal = proposalItemSchema.parse({
  id: "item00000001",
  sessionId: "session00001",
  turnId: null,
  seq: 1,
  createdAt: 0,
  updatedAt: 0,
  kind: "proposal",
  proposalId: "proposal0001",
  summary: "Two rooms",
  status: "pending",
  results: null,
  items: [
    { op: "create_room", ref: "one", name: "Research", tasks: [] },
    { op: "create_room", ref: "two", name: "Review", tasks: [] },
  ],
});

test("selection contains exactly the checked displayed operations in their original order", () => {
  expect(selectedItems(proposal, new Set(["two", "not-shown"]))).toEqual(proposal.items.slice(1));
  expect(selectedItems(proposal, new Set())).toEqual([]);
  expect(selectedItems(proposal, new Set(["two", "one"]))).toEqual(proposal.items);
});

test("result links use the core's target and never link failures without an object", () => {
  const result: SetupResult = {
    ref: "one",
    op: "create_room",
    status: "created",
    id: "some/id",
    target: "room",
    error: null,
  };
  expect(proposalHref(result)).toBe("/rooms/some%2Fid");
  expect(proposalHref({ ...result, target: "agent" })).toBe("/agents?agent=some%2Fid");
  expect(proposalHref({ ...result, target: "project" })).toBe("/projects/some%2Fid");
  expect(proposalHref({ ...result, target: "task" })).toBe("/tasks/some%2Fid");
  expect(proposalHref({ ...result, target: "flow" })).toBe("/flows/some%2Fid");
  expect(proposalHref({ ...result, target: "connection" })).toBe("/settings?section=connections");
  expect(proposalHref({ ...result, status: "failed", id: null })).toBeNull();
});
