import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { exportDocumentSchema, importResultSchema, projectConfigViewSchema } from "@shared/config";
import {
  agentSchema,
  approveGateSchema,
  changesSchema,
  flowRunSchema,
  flowRunViewSchema,
  healthSchema,
  type Item,
  idSchema,
  itemsPageSchema,
  newProjectSchema,
  newTaskSchema,
  noContentSchema,
  okSchema,
  permissionAnswerSchema,
  projectSchema,
  requestChangesSchema,
  runFlowSchema,
  settingsViewSchema,
  stateSchema,
  type Task,
  taskSchema,
} from "@shared/contracts";
import { type IssueImport, issueImportSchema, issueUrlSchema } from "@shared/issue";
import { BUNDLE_MAX_BYTES } from "@shared/limits";
import { databaseStatsSchema } from "@shared/maintenance";
import { pullFeedbackSchema } from "@shared/pull-feedback";
import { revisionHeaderSchema } from "@shared/revision";
import { z } from "zod";
import type { ApiClient } from "./client";

export const COMMAND_HELP = `
Tasks:
  ls [--project ID|NAME] [--agent ID|NAME] [--status STATUS] [--archived|--all] [--query TEXT]
  show TASK
  add --prompt TEXT --project ID|NAME [--agent ID|NAME] [--title TEXT] [--start]
  add --issue URL [--project ID|NAME] [--agent ID|NAME] [--start]
  start TASK | send TASK TEXT | cancel TASK
  answer TASK ANSWER [--request REQUEST_ID] [--permission]
    Plan permission: also pass --plan-revision N --plan-text TEXT from logs TASK
  logs TASK [--follow] | diff TASK | feedback TASK
  archive TASK | unarchive TASK | rm TASK [--yes] [--force]
Projects and agents:
  projects ls | projects add PATH [--name NAME] | projects rm PROJECT [--yes]
  agents ls | agents show AGENT | agents duplicate AGENT --name NAME
Bundles and flows:
  export [FILE] [--dry-run] [--yes]
  import FILE [--dry-run] [--yes]
  flows ls | flows run FLOW --project PROJECT --goal TEXT | flows status RUN_ID
  flows pause|resume|retry|skip|stop RUN_ID --revision N
  flows approve RUN_ID --revision N [--note TEXT]
  flows request-changes RUN_ID --revision N --note TEXT
  Use run.revision from flows status. Resume also cancels a pending pause.
Settings and maintenance:
  config get [KEY] | config set KEY VALUE
  info | compact [--dry-run] [--yes]
All commands above accept --json and --no-open. IDs or exact names are accepted;
ambiguous names are refused. logs --follow emits one JSON item per line with --json.
Destructive commands need a terminal confirmation or --yes. Import previews always
show the exact plan before applying it. Export refuses to overwrite an existing file.`;

export function isApiCommand(args: string[]): boolean {
  const name = args[0];
  if (name === "start" || name === "logs") return args.slice(1).some((arg) => !arg.startsWith("-"));
  return [
    "ls",
    "show",
    "add",
    "send",
    "answer",
    "cancel",
    "diff",
    "feedback",
    "archive",
    "unarchive",
    "rm",
    "projects",
    "agents",
    "export",
    "import",
    "flows",
    "config",
    "info",
    "compact",
  ].includes(name ?? "");
}

const optionsByCommand: Record<string, Record<string, "string" | "boolean">> = {
  ls: {
    project: "string",
    agent: "string",
    status: "string",
    archived: "boolean",
    all: "boolean",
    query: "string",
  },
  show: {},
  add: {
    issue: "string",
    prompt: "string",
    project: "string",
    agent: "string",
    title: "string",
    start: "boolean",
  },
  start: {},
  send: {},
  answer: {
    request: "string",
    permission: "boolean",
    "plan-revision": "string",
    "plan-text": "string",
  },
  cancel: {},
  logs: { follow: "boolean" },
  diff: {},
  feedback: {},
  archive: {},
  unarchive: {},
  rm: { yes: "boolean", force: "boolean" },
  "projects ls": {},
  "projects add": { name: "string" },
  "projects rm": { yes: "boolean" },
  "agents ls": {},
  "agents show": {},
  "agents duplicate": { name: "string" },
  export: { "dry-run": "boolean", yes: "boolean" },
  import: { "dry-run": "boolean", yes: "boolean" },
  "flows ls": {},
  "flows run": { project: "string", goal: "string" },
  "flows status": {},
  "flows pause": { revision: "string" },
  "flows resume": { revision: "string" },
  "flows retry": { revision: "string" },
  "flows skip": { revision: "string" },
  "flows stop": { revision: "string" },
  "flows approve": { revision: "string", note: "string" },
  "flows request-changes": { revision: "string", note: "string" },
  "config get": {},
  "config set": {},
  info: {},
  compact: { "dry-run": "boolean", yes: "boolean" },
};

export function parseCommand(args: string[]) {
  const grouped = ["projects", "agents", "flows", "config"].includes(args[0] ?? "");
  const command = args.slice(0, grouped ? 2 : 1).join(" ");
  const allowed = optionsByCommand[command];
  if (!allowed) throw new Error(`Unknown command "${command}". Run vataha --help.`);
  const options = Object.fromEntries(
    Object.entries({ ...allowed, json: "boolean" as const, "no-open": "boolean" as const }).map(
      ([name, type]) => [name, { type }],
    ),
  );
  const parsed = parseArgs({
    args: args.slice(grouped ? 2 : 1),
    options,
    allowPositionals: true,
    strict: true,
  });
  return { command, ...parsed };
}

export function selectEntity<T extends { id: string; name?: string; title?: string }>(
  entries: T[],
  value: string,
  kind: string,
): T {
  const exact = entries.find((entry) => entry.id === value);
  if (exact) return exact;
  const named = entries.filter((entry) => (entry.name ?? entry.title) === value);
  if (named.length !== 1)
    throw new Error(
      named.length
        ? `More than one ${kind} is named "${value}". Use an ID.`
        : `No ${kind} matches "${value}".`,
    );
  const entry = named[0];
  if (!entry) throw new Error(`No ${kind} matches "${value}".`);
  return entry;
}

async function confirm(message: string, yes: boolean): Promise<void> {
  if (yes) return;
  if (!process.stdin.isTTY)
    throw new Error(`${message} Pass --yes to confirm, or use --dry-run where available.`);
  const input = createInterface({ input: process.stdin, output: process.stderr });
  try {
    if (!/^y(es)?$/i.test((await input.question(`${message} [y/N] `)).trim()))
      throw new Error("Cancelled. Nothing was changed.");
  } finally {
    input.close();
  }
}

function print(value: unknown, json: boolean): void {
  if (json || !Array.isArray(value)) {
    console.log(
      typeof value === "string" && !json ? value : JSON.stringify(value, null, json ? 0 : 2),
    );
    return;
  }
  if (!value.length) {
    console.log("No results.");
    return;
  }
  for (const row of value) console.log(JSON.stringify(row));
}

async function taskItems(api: ApiClient, id: string, after = -1): Promise<Item[]> {
  const items: Item[] = [];
  let before: number | undefined;
  while (true) {
    const page = await api(
      "GET",
      `/api/tasks/${encodeURIComponent(id)}/items?limit=200${before === undefined ? "" : `&before=${before}`}`,
      itemsPageSchema,
    );
    items.unshift(...page.items.filter((item) => item.seq >= after));
    const first = page.items[0]?.seq;
    if (!page.hasMore || first === undefined || first <= after) return items;
    before = first;
  }
}

async function logs(api: ApiClient, task: Task, follow: boolean, json: boolean): Promise<void> {
  let stopped = false;
  let after = -1;
  const printed = new Map<string, string>();
  const stop = () => {
    stopped = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    do {
      const items = await taskItems(api, task.id, after);
      for (const item of items) {
        const version = JSON.stringify(item);
        if (printed.get(item.id) === version) continue;
        printed.set(item.id, version);
        print(
          json
            ? item
            : `${item.seq} ${item.kind} ${"text" in item ? item.text : JSON.stringify(item)}`,
          json,
        );
      }
      // Keep polling the latest page so streamed edits to an existing item are visible.
      const tail = items.slice(-200);
      if (tail[0]) after = tail[0].seq;
      const ids = new Set(tail.map((item) => item.id));
      for (const id of printed.keys()) if (!ids.has(id)) printed.delete(id);
      if (follow && !stopped) await Bun.sleep(500);
    } while (follow && !stopped);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

/** Errors propagate to the CLI's one exit/error handler; writes are never retried. */
export async function runCommand(args: string[], api: ApiClient): Promise<void> {
  const { command, values, positionals } = parseCommand(args);
  const json = values.json === true;
  const yes = values.yes === true;
  const option = (name: string): string | undefined =>
    typeof values[name] === "string" ? values[name] : undefined;
  const requiredOption = (name: string) => {
    const value = option(name);
    if (!value) throw new Error(`--${name} is required.`);
    return value;
  };
  const positional = (index = 0) => {
    const value = positionals[index];
    if (!value) throw new Error(`Missing argument for ${command}. Run vataha --help.`);
    return value;
  };
  const maximum = ["send", "answer", "config set"].includes(command)
    ? 2
    : ["ls", "add", "projects ls", "agents ls", "flows ls", "info", "compact"].includes(command)
      ? 0
      : 1;
  if (positionals.length > maximum)
    throw new Error(`Too many arguments for ${command}. Quote text containing spaces.`);
  const state = () => api("GET", "/api/state", stateSchema);
  const task = async () => selectEntity((await state()).tasks, positional(), "task");
  const project = async (value: string) =>
    selectEntity(await api("GET", "/api/projects", z.array(projectSchema)), value, "project");
  const agent = async (value: string) =>
    selectEntity(await api("GET", "/api/agents", z.array(agentSchema)), value, "agent");
  const taskPath = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;
  let result: unknown;
  switch (command) {
    case "ls": {
      if (values.all && values.archived) throw new Error("Choose --all or --archived.");
      const snapshot = await state();
      const projectId = option("project")
        ? selectEntity(snapshot.projects, requiredOption("project"), "project").id
        : null;
      const agentId = option("agent")
        ? selectEntity(snapshot.agents, requiredOption("agent"), "agent").id
        : null;
      const status = option("status");
      if (status && !["todo", "working", "needs_you", "review", "done"].includes(status))
        throw new Error("Unknown task status.");
      result = snapshot.tasks.filter(
        (entry) =>
          (values.all ||
            (values.archived ? entry.archivedAt !== null : entry.archivedAt === null)) &&
          (!projectId || entry.projectId === projectId) &&
          (!agentId || entry.agentId === agentId) &&
          (!status || entry.status === status) &&
          (!option("query") ||
            `${entry.title}\n${entry.prompt}`
              .toLowerCase()
              .includes(requiredOption("query").toLowerCase())),
      );
      break;
    }
    case "show":
      result = await task();
      break;
    case "add": {
      const issue = option("issue") ? issueUrlSchema.parse(option("issue")) : null;
      const projects = await api("GET", "/api/projects", z.array(projectSchema));
      const selected = option("project")
        ? selectEntity(projects, requiredOption("project"), "project")
        : issue
          ? (projects.find((entry) => entry.path === process.cwd()) ??
            (projects.length === 1 ? projects[0] : undefined))
          : undefined;
      if (!selected) throw new Error("Choose a project with --project ID|NAME.");
      let imported: IssueImport | undefined;
      if (issue) {
        const config = await api(
          "GET",
          `/api/projects/${selected.id}/config`,
          projectConfigViewSchema,
        );
        imported = await api("POST", "/api/issues/import", issueImportSchema, {
          projectId: selected.id,
          expectedRevision: config.revision,
          url: issue,
        });
      }
      const input = newTaskSchema.parse({
        prompt: option("prompt") ?? imported?.prompt ?? requiredOption("prompt"),
        projectId: selected.id,
        ...(option("agent") ? { agentId: (await agent(requiredOption("agent"))).id } : {}),
        title: option("title") ?? imported?.title,
        issueImportId: imported?.id,
        taskType: imported?.taskType,
      });
      const created = await api("POST", "/api/tasks", taskSchema, input);
      result = values.start
        ? await api(
            "POST",
            `${taskPath(created.id)}/start`,
            taskSchema,
            undefined,
            created.revision,
          )
        : created;
      break;
    }
    case "start":
    case "cancel":
    case "archive":
    case "unarchive": {
      const current = await task();
      const action = { start: "start", cancel: "stop", archive: "archive", unarchive: "restore" }[
        command
      ];
      result = await api(
        "POST",
        `${taskPath(current.id)}/${action}`,
        taskSchema,
        { expectedRevision: current.revision },
        current.revision,
      );
      break;
    }
    case "send": {
      const current = await task();
      result = await api("POST", `${taskPath(current.id)}/send`, taskSchema, {
        text: positional(1),
        expectedRevision: current.revision,
      });
      break;
    }
    case "answer": {
      const current = await task();
      const kind = values.permission ? "permission" : "question";
      const pending = (await taskItems(api, current.id)).filter(
        (item) =>
          (item.kind === "question" || item.kind === "permission") &&
          item.kind === kind &&
          item.status === "pending" &&
          (!option("request") || item.requestId === option("request")),
      );
      if (pending.length !== 1)
        throw new Error(
          pending.length
            ? "Several requests are pending. Use --request with the shown request ID."
            : `No pending ${kind}. Use show or logs to inspect the task.`,
        );
      const item = pending[0];
      if (!item || (item.kind !== "question" && item.kind !== "permission"))
        throw new Error("Request is no longer available.");
      result = await api(
        "POST",
        `/api/${kind === "permission" ? "permissions" : "questions"}/${encodeURIComponent(item.requestId)}/answer`,
        okSchema,
        item.kind === "permission"
          ? permissionAnswerSchema.parse({
              optionId: positional(1) === "cancel" ? null : positional(1),
              ...(item.planReview
                ? {
                    expectedRevision: revisionHeaderSchema.parse(requiredOption("plan-revision")),
                    expectedPlanText: requiredOption("plan-text"),
                  }
                : {}),
            })
          : { answer: positional(1) },
      );
      break;
    }
    case "logs":
      await logs(api, await task(), values.follow === true, json);
      return;
    case "feedback": {
      const current = await task();
      result = await api(
        "GET",
        `${taskPath(current.id)}/pull-request/feedback`,
        pullFeedbackSchema,
      );
      break;
    }
    case "diff": {
      const current = await task();
      result = await api("GET", `${taskPath(current.id)}/changes`, changesSchema);
      break;
    }
    case "rm": {
      const current = await task();
      await confirm(`Delete task "${current.title}" (${current.id}) and its history?`, yes);
      await api(
        "DELETE",
        `${taskPath(current.id)}${values.force ? "?force=true" : ""}`,
        noContentSchema,
        undefined,
        current.revision,
      );
      result = { removed: current.id };
      break;
    }
    case "projects ls":
      result = await api("GET", "/api/projects", z.array(projectSchema));
      break;
    case "projects add":
      result = await api(
        "POST",
        "/api/projects",
        projectSchema,
        newProjectSchema.parse({ path: resolve(positional()), name: option("name") }),
      );
      break;
    case "projects rm": {
      const current = await project(positional());
      const config = await api(
        "GET",
        `/api/projects/${current.id}/config`,
        projectConfigViewSchema,
      );
      await confirm(`Remove project "${current.name}" (${current.id})?`, yes);
      await api(
        "DELETE",
        `/api/projects/${current.id}`,
        noContentSchema,
        undefined,
        config.revision,
      );
      result = { removed: current.id };
      break;
    }
    case "agents ls":
      result = await api("GET", "/api/agents", z.array(agentSchema));
      break;
    case "agents show":
      result = await agent(positional());
      break;
    case "agents duplicate": {
      const source = await agent(positional());
      const document = await api("POST", "/api/export", exportDocumentSchema, {
        agentIds: [source.id],
        flowIds: [],
      });
      const name = requiredOption("name");
      const exported = document.agents[0];
      if (!exported)
        throw new Error("The source agent is no longer available. Reload agents and retry.");
      exported.name = name;
      const preview = await api("POST", "/api/import", importResultSchema, {
        document,
        dryRun: true,
      });
      if (preview.plan.problems.length) throw new Error(preview.plan.problems.join("\n"));
      if (
        preview.plan.agents.some((entry) => entry.action !== "create" || entry.finalName !== name)
      )
        throw new Error("An agent with this name already exists. Choose a different name.");
      const imported = await api("POST", "/api/import", importResultSchema, {
        document,
        fingerprint: preview.fingerprint,
      });
      const id = imported.agentIds[exported.key];
      if (!id)
        throw new Error(
          "The import did not return the duplicate agent. Run agents ls before retrying.",
        );
      result = await agent(id);
      break;
    }
    case "export": {
      const document = await api("GET", "/api/export", exportDocumentSchema);
      const preview = {
        agents: document.agents.map((entry) => entry.name),
        flows: document.flows.map((entry) => entry.name),
        file: positionals[0] ?? null,
      };
      if (values["dry-run"]) {
        result = preview;
        break;
      }
      if (!positionals[0]) {
        result = document;
        break;
      }
      console.error(JSON.stringify(preview, null, 2));
      await confirm(`Export this bundle to ${positionals[0]}?`, yes);
      await writeFile(resolve(positionals[0]), `${JSON.stringify(document, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      result = preview;
      break;
    }
    case "import": {
      const file = resolve(positional());
      if ((await stat(file)).size > BUNDLE_MAX_BYTES)
        throw new Error("A bundle must be 2 MB or smaller. Export fewer agents or flows.");
      const document: unknown = JSON.parse(await readFile(file, "utf8"));
      const preview = await api("POST", "/api/import", importResultSchema, {
        document,
        dryRun: true,
      });
      if (values["dry-run"]) {
        result = preview;
        break;
      }
      console.error(JSON.stringify(preview.plan, null, 2));
      if (preview.plan.problems.length)
        throw new Error("Import preview has problems. Fix the bundle and preview it again.");
      await confirm("Apply this import plan?", yes);
      result = await api("POST", "/api/import", importResultSchema, {
        document,
        fingerprint: preview.fingerprint,
      });
      break;
    }
    case "flows ls":
      result = (await state()).flows;
      break;
    case "flows run": {
      const flow = selectEntity((await state()).flows, positional(), "flow");
      result = await api(
        "POST",
        `/api/flows/${flow.id}/run`,
        flowRunSchema,
        runFlowSchema.parse({
          projectId: (await project(requiredOption("project"))).id,
          goal: requiredOption("goal"),
        }),
        flow.revision,
      );
      break;
    }
    case "flows status":
      result = await api(
        "GET",
        `/api/flow-runs/${encodeURIComponent(positional())}`,
        flowRunViewSchema,
      );
      break;
    case "flows pause":
    case "flows resume":
    case "flows retry":
    case "flows skip":
    case "flows stop":
    case "flows approve":
    case "flows request-changes": {
      const id = idSchema.parse(positional());
      const expectedRevision = revisionHeaderSchema.parse(requiredOption("revision"));
      const action = command.slice("flows ".length);
      const path = `/api/flow-runs/${id}/${action === "resume" ? "pause" : action}`;
      let body: { expectedRevision: number; note?: string | undefined; paused?: boolean } = {
        expectedRevision,
      };
      if (action === "approve")
        body = approveGateSchema.parse({ expectedRevision, note: option("note") });
      if (action === "request-changes")
        body = requestChangesSchema.parse({ expectedRevision, note: requiredOption("note") });
      if (action === "pause" || action === "resume") body.paused = action === "pause";
      result = await api("POST", path, flowRunSchema, body);
      break;
    }
    case "config get": {
      const settings = await api("GET", "/api/settings", settingsViewSchema);
      if (positionals[0] && !Object.hasOwn(settings, positionals[0]))
        throw new Error(`Setting "${positionals[0]}" is unset or unknown.`);
      result = positionals[0] ? settings[positionals[0]] : settings;
      break;
    }
    case "config set": {
      const settings = await api("GET", "/api/settings", settingsViewSchema);
      const raw = positional(1);
      let value: z.infer<ReturnType<typeof z.json>>;
      try {
        value = z.json().parse(JSON.parse(raw));
      } catch {
        value = raw;
      }
      result = await api(
        "PUT",
        `/api/settings/${encodeURIComponent(positional())}`,
        settingsViewSchema,
        { value, expectedRevision: settings.revision },
      );
      break;
    }
    case "info": {
      const snapshot = await state();
      result = {
        ...(await api("GET", "/api/health", healthSchema)),
        dataDir: snapshot.dataDir,
        tasks: snapshot.tasks.length,
        projects: snapshot.projects.length,
        agents: snapshot.agents.length,
        engines: snapshot.engines.map((entry) => ({
          id: entry.id,
          label: entry.label,
          enabled: entry.enabled !== false,
          status: entry.status,
          quota: entry.quota,
        })),
      };
      break;
    }
    case "compact": {
      const stats = await api("GET", "/api/db/stats", databaseStatsSchema);
      if (values["dry-run"]) {
        result = stats;
        break;
      }
      console.error(JSON.stringify(stats, null, 2));
      if (stats.busy)
        throw new Error("Wait for running tasks and retention to finish before compacting.");
      await confirm(
        `Compact database (estimated ${stats.estimatedBytes} bytes afterwards)? The core pauses during compaction.`,
        yes,
      );
      result = await api("POST", "/api/db/compact", databaseStatsSchema, {
        expectedRevision: stats.revision,
      });
      break;
    }
    default:
      throw new Error(`Unknown command "${command}".`);
  }
  print(result, json);
}
