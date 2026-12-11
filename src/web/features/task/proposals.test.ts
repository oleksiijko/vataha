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

test("flow consent describes fixed and explicit access, including judges", async () => {
  const { flowAssignments, predicateDescription } = await import("./proposals");
  const base = {
    id: "block",
    name: "Work",
    position: { x: 0, y: 0 },
    instructions: "Check the result",
  };
  expect(
    flowAssignments({
      ...base,
      type: "race",
      contenders: [{ agentId: "a" }, { agentId: "b" }],
      judge: { agentId: "c" },
    }),
  ).toEqual([
    { role: "Contender 1", agentId: "a", access: "write" },
    { role: "Contender 2", agentId: "b", access: "write" },
    { role: "Judge", agentId: "c", access: "read" },
  ]);
  expect(
    flowAssignments({
      ...base,
      type: "debate",
      authorAgentId: "a",
      criticAgentId: "b",
      maxRounds: 2,
    }),
  ).toEqual([
    { role: "Author", agentId: "a", access: "write" },
    { role: "Critic", agentId: "b", access: "read" },
  ]);
  const members = [{ role: "Research", agentId: "a", access: "read" as const }];
  expect(flowAssignments({ ...base, type: "team", members })).toEqual(members);
  expect(
    predicateDescription({
      all: [
        { field: "outcome", op: "==", value: "approved" },
        {
          any: [
            { field: "exitCode", op: "==", value: 0 },
            { field: "data.ready", op: "==", value: true },
          ],
        },
      ],
    }),
  ).toBe('(outcome == "approved" and (exitCode == 0 or data.ready == true))');
});
