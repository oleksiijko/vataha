// Helpers for the section 19 tests that drive a real core over HTTP.

import type { ImportResult, ProjectConfigView } from "@shared/config";
import { type Agent, type ItemsPage, roomWithMembersSchema, type Task } from "@shared/contracts";
import type { TestCore } from "../testing";

const WAIT_MS = 15_000;

export type Api = ReturnType<typeof apiOf>;

export function apiOf(core: TestCore) {
  const request = async <T>(method: string, path: string, body?: unknown, status = 200) => {
    // Ordinary fixtures act like a client that opened the current configuration. Race
    // tests supply an explicit older revision; malformed requests use core.api directly.
    const target = /^\/api\/projects\/([^/]+)(?:\/(config(?:\/(?:save|approve))?|rules))?$/.exec(
      path,
    );
    if (
      target &&
      (method === "PUT" ||
        (method === "POST" && (target[2] === "config/save" || target[2] === "config/approve")) ||
        method === "PATCH")
    ) {
      const fields = (body ?? {}) as Record<string, unknown>;
      if (
        !("expectedRevision" in fields) &&
        (method !== "PATCH" || "setupCommand" in fields || "checkCommand" in fields)
      ) {
        const current = await request<ProjectConfigView>(
          "GET",
          `/api/projects/${target[1]}/config`,
        );
        body = { ...fields, expectedRevision: current.revision };
      }
    }
    const agentTarget = /^\/api\/agents\/([^/]+)(?:\/launch)?$/.exec(path);
    if (agentTarget && (method === "PATCH" || method === "DELETE")) {
      const fields = (body ?? {}) as Record<string, unknown>;
      if (!("expectedRevision" in fields)) {
        const current = (await request<Agent[]>("GET", "/api/agents")).find(
          (agent) => agent.id === agentTarget[1],
        );
        body = { ...fields, expectedRevision: current?.revision ?? 0 };
      }
    }
    if (path === "/api/import" && method === "POST" && status === 201) {
      const fields = (body ?? {}) as Record<string, unknown>;
      if (!("fingerprint" in fields)) {
        const preview = await request<ImportResult>("POST", path, { ...fields, dryRun: true });
        body = { ...fields, fingerprint: preview.fingerprint };
      }
    }
    const roomTarget = /^\/api\/rooms\/([^/]+)\/(members|messages|pause|resume)$/.exec(path);
    if (method === "POST" && roomTarget) {
      const fields = (body ?? {}) as Record<string, unknown>;
      if (!("expectedRevision" in fields)) {
        const room = roomWithMembersSchema
          .array()
          .parse(await request("GET", "/api/rooms"))
          .find((room) => room.id === roomTarget[1]);
        body = { ...fields, expectedRevision: room?.revision ?? 1 };
      }
    }
    const res = await core.api(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status !== status) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return (text === "" ? null : JSON.parse(text)) as T;
  };
  /** The error message of a request that must fail with `status`. */
  const refused = async (method: string, path: string, body: unknown, status: number) =>
    (await request<{ error: string }>(method, path, body, status)).error;
  return {
    request,
    refused,
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body?: unknown, status = 200) => request<T>("POST", path, body, status),
    put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
    patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
    task: (id: string) => request<Task>("GET", "/api/tasks").then((all) => findTask(all, id)),
    items: async (taskId: string) =>
      (await request<ItemsPage>("GET", `/api/tasks/${taskId}/items?limit=500`)).items,
  };
}

function findTask(all: unknown, id: string): Task {
  const task = (all as Task[]).find((t) => t.id === id);
  if (!task) throw new Error(`No task ${id}`);
  return task;
}

/** Polls `read` until it returns something other than undefined. */
export async function eventually<T>(
  read: () => T | undefined | Promise<T | undefined>,
  what = "the expected state",
): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`No ${what} within ${WAIT_MS} ms`);
    await Bun.sleep(20);
  }
}

/** Waits until the task is in `status` (and has the attention kind, when given). */
export const settled = (
  api: Api,
  taskId: string,
  status: Task["status"],
  attention?: NonNullable<Task["attention"]>["kind"],
) =>
  eventually(
    async () => {
      const task = await api.task(taskId);
      const match =
        task.status === status && (attention === undefined || task.attention?.kind === attention);
      return match ? task : undefined;
    },
    `task ${taskId} in ${status}${attention ? `/${attention}` : ""}`,
  );

/** Everything the agent said in the task, one message per line. */
export async function agentText(api: Api, taskId: string): Promise<string> {
  return (await api.items(taskId))
    .flatMap((i) => (i.kind === "agent_message" ? [i.text] : []))
    .join("\n");
}
