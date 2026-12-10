import { expect, spyOn, test } from "bun:test";
import type { BusEventFrame } from "@shared/contracts";
import { createBus } from "./bus";

test("delivers events to their handlers and to catch-all handlers", () => {
  const bus = createBus();
  const removed: string[] = [];
  const all: BusEventFrame[] = [];
  const off = bus.on("task.removed", ({ taskId }) => removed.push(taskId));
  bus.onAny((frame) => all.push(frame));

  bus.emit("task.removed", { taskId: "aaaaaaaaaaaa" });
  bus.emit("flow.removed", { flowId: "bbbbbbbbbbbb" });
  off();
  bus.emit("task.removed", { taskId: "cccccccccccc" });

  expect(removed).toEqual(["aaaaaaaaaaaa"]);
  expect(all.map((f) => f.t)).toEqual(["task.removed", "flow.removed", "task.removed"]);
});

test("a throwing handler is logged and does not stop the others", () => {
  const bus = createBus();
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const seen: string[] = [];
  bus.on("agent.removed", () => {
    throw new Error("boom");
  });
  bus.on("agent.removed", ({ agentId }) => seen.push(agentId));
  bus.emit("agent.removed", { agentId: "aaaaaaaaaaaa" });
  expect(seen).toEqual(["aaaaaaaaaaaa"]);
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});
