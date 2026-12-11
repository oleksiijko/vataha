// The `setup` tools of the built-in MCP server (docs/ARCHITECTURE.md, section 8): read the
// current setup, and propose changes. None of them changes anything or returns a secret.

import { type Engine, proposeSetupInputSchema } from "@shared/contracts";
import { z } from "zod";
import type { Connections } from "../connections/connections";
import type { Db } from "../db/db";
import {
  getSession,
  getTask,
  listAgents,
  listFlows,
  listProjects,
  listRoomsWithMembers,
  listTasks,
} from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import {
  BUILTIN_SERVER_NAME,
  defineTool,
  type McpTool,
  type McpToolRegistry,
  ToolError,
} from "../mcp/server";
import type { PermissionPolicy } from "../sessions/types";
import type { SetupFlows } from "./plan";
import type { SetupService } from "./setup";
import { excerpt, listing } from "./text";

export const SETUP_TOOL_NAMES = [
  "list_projects",
  "list_engines",
  "list_agents",
  "list_tasks",
  "list_flows",
  "list_rooms",
  "list_connections",
  "propose_setup",
] as const;

/** Most tasks a listing shows; the newest come first. */
const LISTED_TASKS_MAX = 100;

export interface SetupToolDeps {
  db: Db;
  engines: Pick<EngineRegistry, "list">;
  connections: Pick<Connections, "list">;
  flows: SetupFlows | null;
  setup: Pick<SetupService, "propose">;
}

const noInput = z.object({});

/** A fixed word for an engine's state: its own error output may hold a secret from its environment. */
function engineState(engine: Engine): string {
  const status = engine.status;
  if (!status) return "not checked";
  if (!status.installed) return "not installed";
  if (status.loggedIn === false) return "not signed in";
  return status.problem ? "failed to start" : "ready";
}

export function registerSetupTools(registry: McpToolRegistry, deps: SetupToolDeps): void {
  const { db } = deps;
  const tools = [
    defineTool({
      name: "list_projects",
      description:
        "Lists the projects: the folders the user works in, with their setup and check commands.",
      input: noInput,
      run: () =>
        listing(
          "projects",
          listProjects(db).map((p) => ({
            id: p.id,
            name: p.name,
            path: p.path,
            setupCommand: p.setupCommand,
            checkCommand: p.checkCommand,
          })),
        ),
    }),
    defineTool({
      name: "list_engines",
      description:
        "Lists the engines (coding command-line tools) this app knows, whether each is ready, and the models and modes it offered. An agent can only run on an installed engine.",
      input: noInput,
      run: () =>
        listing(
          "engines",
          // The launch line is left out: a custom engine's environment may hold a secret.
          deps.engines.list().map((e) => ({
            id: e.id,
            label: e.label,
            state: engineState(e),
            models: e.models.map((m) => m.id),
            modes: e.modes.map((m) => m.id),
          })),
          ["state is ready, not installed, not signed in, failed to start or not checked."],
        ),
    }),
    defineTool({
      name: "list_agents",
      description:
        "Lists the agents: named presets of an engine, model, mode, autonomy and instructions.",
      input: noInput,
      run: () =>
        listing(
          "agents",
          listAgents(db).map((a) => ({
            id: a.id,
            name: a.name,
            engineId: a.engineId,
            model: a.model,
            engineMode: a.engineMode,
            autonomy: a.autonomy,
            instructions: excerpt(a.instructions),
          })),
        ),
    }),
    defineTool({
      name: "list_tasks",
      description:
        "Lists the tasks on the board that are not archived, newest first, with their status, project, agent and prompt.",
      input: noInput,
      run: () => {
        const tasks = listTasks(db)
          .filter(
            (t) => t.parentTaskId === null || getTask(db, t.parentTaskId)?.kind === "assembly",
          )
          .sort((a, b) => b.createdAt - a.createdAt);
        const shown = tasks.slice(0, LISTED_TASKS_MAX);
        return listing(
          "tasks",
          shown.map((t) => ({
            id: t.id,
            title: t.title,
            kind: t.kind,
            parentTaskId: t.parentTaskId,
            status: t.status,
            projectId: t.projectId,
            agentId: t.agentId,
            roomId: t.roomId,
            prompt: excerpt(t.prompt),
          })),
          tasks.length > shown.length
            ? [`${tasks.length - shown.length} older tasks are not shown.`]
            : [],
        );
      },
    }),
    defineTool({
      name: "list_flows",
      description:
        "Lists the saved flows with their blocks, and the flow templates create_flow can start from.",
      input: noInput,
      run: () => {
        const templates = deps.flows
          ? deps.flows.templates.map(
              (t) => `- template ${t.id} ("${t.name}"), roles: ${t.roles.join(", ")}`,
            )
          : [];
        const notes = deps.flows
          ? templates.length > 0
            ? ["Flow templates for create_flow:", ...templates]
            : ["There are no flow templates."]
          : ["Flows cannot be created from this chat yet."];
        return listing(
          "flows",
          listFlows(db).map((f) => ({
            id: f.id,
            name: f.name,
            blocks: f.graph.blocks.map((b) => ({ id: b.id, type: b.type, name: b.name })),
          })),
          notes,
        );
      },
    }),
    defineTool({
      name: "list_rooms",
      description: "Lists the rooms, the group chats where tasks talk, with their members.",
      input: noInput,
      run: () =>
        listing(
          "rooms",
          listRoomsWithMembers(db).map((r) => ({
            id: r.id,
            name: r.name,
            paused: r.paused,
            members: r.members.map((m) => ({ handle: m.handle, taskId: m.taskId })),
          })),
        ),
    }),
    defineTool({
      name: "list_connections",
      description:
        "Lists the connections: external MCP servers given to every agent session. Secret values are never shown, only the names of the variables and headers that are set.",
      input: noInput,
      run: () =>
        listing(
          "connections",
          // Arguments are left out: one may carry a secret typed into them.
          deps.connections.list().map((c) =>
            c.transport === "stdio"
              ? {
                  id: c.id,
                  name: c.name,
                  enabled: c.enabled,
                  transport: c.transport,
                  command: c.config.command,
                  envKeys: c.config.envKeys,
                }
              : {
                  id: c.id,
                  name: c.name,
                  enabled: c.enabled,
                  transport: c.transport,
                  url: c.config.url,
                  headerNames: c.config.headerNames,
                },
          ),
        ),
    }),
    defineTool({
      name: "propose_setup",
      description: [
        "Shows the user a plan as a card and waits until they apply or dismiss it. This call creates nothing; the user may edit, remove or reorder the items first. Call the list tools before proposing.",
        "Items run in order: add_project (a folder), set_project_commands (a project's setup or check command), create_agent, create_task (start: true starts it once created), create_flow (a whole graph, or a template from list_flows with an agent for each role), create_room (tasks that talk to each other) and add_connection (an MCP server; name the environment variables or headers it needs, never their values).",
        "Answers with what was created, or that the plan is still open; then the outcome comes later as a message.",
      ].join(" "),
      input: proposeSetupInputSchema,
      run: (input, ctx) => deps.setup.propose(ctx.session, input, ctx.signal),
    }),
  ];
  for (const tool of tools) registry.add("setup", forLiveChat(db, tool));
}

/** A request that reached the core just before a reset still holds the ended chat: refused. */
function forLiveChat(db: Db, tool: McpTool): McpTool {
  return {
    ...tool,
    run(input, ctx) {
      if (!getSession(db, ctx.session.id)) throw new ToolError("The chat was reset.");
      return tool.run(input, ctx);
    },
  };
}

/**
 * The setup chat may only call its own tools: every other permission request it makes is
 * refused, never asked, since no one in that chat could answer (section 11). Other sessions
 * go to `next`, or are asked as usual.
 *
 * Only an engine with its own tools off runs the chat (Claude Code, which titles an MCP call
 * `mcp__<server>__<tool>`), so only that exact form of a setup tool's name is allowed.
 */
export function setupPermissionPolicy(next: PermissionPolicy | null = null): PermissionPolicy {
  const allowed = new Set(SETUP_TOOL_NAMES.map((tool) => `mcp__${BUILTIN_SERVER_NAME}__${tool}`));
  return {
    decide(input) {
      // Only the setup chat runs without a task.
      if (input.taskId !== null) return next ? next.decide(input) : "ask";
      const { kind, name, command, paths } = input.request;
      const ownTool = kind === "other" && command === null && paths.length === 0;
      return ownTool && allowed.has(name) ? "allow" : "deny";
    },
  };
}
