import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { builtinMcpSpec } from "../mcp/builtin";
import { acpMcpServers, engineEvents } from "./acp-session";

describe("acpMcpServers", () => {
  const specs = [
    {
      name: "vataha",
      transport: "http" as const,
      url: "http://127.0.0.1:1/mcp/k",
      headers: { A: "b" },
    },
    { name: "tool", transport: "stdio" as const, command: "tool", args: ["-x"], env: { K: "v" } },
  ];

  test("passes HTTP servers to engines that support them", () => {
    expect(acpMcpServers(specs, true)).toEqual([
      {
        type: "http",
        name: "vataha",
        url: "http://127.0.0.1:1/mcp/k",
        headers: [{ name: "A", value: "b" }],
      },
      { name: "tool", command: "tool", args: ["-x"], env: [{ name: "K", value: "v" }] },
    ]);
  });

  test("bridges HTTP servers through the stdio shim otherwise", () => {
    const [shim] = acpMcpServers(specs, false);
    expect(shim).toMatchObject({ name: "vataha", command: process.execPath });
    expect(shim && "args" in shim ? shim.args.slice(1) : []).toEqual([
      "mcp-shim",
      "http://127.0.0.1:1/mcp/k",
    ]);
    expect(shim && "args" in shim ? shim.args[0] : "").toEndWith(join("src", "cli", "index.ts"));
    expect(shim && "env" in shim ? shim.env : []).toEqual([
      { name: "VATAHA_MCP_HEADERS", value: '{"A":"b"}' },
    ]);
  });

  test("the shim gets the built-in server's key in a header, not in its arguments", () => {
    const [shim] = acpMcpServers([builtinMcpSpec("http://127.0.0.1:1", "s3cr3tkey")], false);
    expect(shim && "args" in shim ? shim.args.slice(1) : []).toEqual([
      "mcp-shim",
      "http://127.0.0.1:1/mcp",
    ]);
    expect(shim && "env" in shim ? shim.env : []).toEqual([
      { name: "VATAHA_MCP_HEADERS", value: '{"Authorization":"Bearer s3cr3tkey"}' },
    ]);
  });
});

describe("engineEvents", () => {
  test("maps message chunks, keeping their message id", () => {
    expect(
      engineEvents({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "hi", annotations: { priority: 1 } },
      }),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: "m1", text: "hi" }]);
    expect(
      engineEvents({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "resource_link", name: "a.ts", uri: "file:///a.ts" },
      }),
    ).toEqual([
      { type: "text", kind: "agent_thought", messageId: null, text: "[a.ts](file:///a.ts)" },
    ]);
    expect(
      engineEvents({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "echo" },
      }),
    ).toEqual([]);
  });

  test("maps tool calls without protocol metadata", () => {
    expect(
      engineEvents({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "out" }, _meta: { x: 1 } },
          { type: "diff", path: "/a", oldText: null, newText: "b" },
        ],
        locations: [{ path: "/a" }],
      }),
    ).toEqual([
      {
        type: "tool",
        tool: {
          toolCallId: "t1",
          status: "completed",
          content: [
            { type: "content", content: { type: "text", text: "out" } },
            { type: "diff", path: "/a", oldText: null, newText: "b" },
          ],
          locations: [{ path: "/a" }],
        },
      },
    ]);
  });

  test("maps plans, notices and config options; drops the rest", () => {
    expect(
      engineEvents({
        sessionUpdate: "plan",
        entries: [{ content: "a", status: "pending", priority: "high" }],
      }),
    ).toEqual([{ type: "plan", entries: [{ content: "a", status: "pending" }] }]);
    expect(
      engineEvents({
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId: "p", content: "# Plan" },
      }),
    ).toEqual([{ type: "plan", entries: [{ content: "# Plan", status: "in_progress" }] }]);
    expect(engineEvents({ sessionUpdate: "plan_removed", planId: "p" })).toEqual([
      { type: "plan", entries: [] },
    ]);
    expect(
      engineEvents({
        sessionUpdate: "notice",
        severity: "error",
        title: "Quota",
        description: "spent",
      }),
    ).toEqual([{ type: "notice", level: "error", text: "Quota: spent" }]);
    expect(
      engineEvents({
        sessionUpdate: "config_option_update",
        configOptions: [
          {
            id: "m",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "a",
            options: [{ group: "g", name: "G", options: [{ value: "a", name: "A" }] }],
          },
        ],
      }),
    ).toEqual([
      {
        type: "choices",
        choices: { models: [{ id: "a", name: "A", description: null }], modes: [] },
      },
    ]);
    expect(engineEvents({ sessionUpdate: "current_mode_update", currentModeId: "x" })).toEqual([]);
  });
});
