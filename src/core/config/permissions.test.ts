// Permission rules, per-agent launch settings and connection access, through the HTTP API
// with the fake engine (section 19).

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import type { AgentLaunch, PermissionRule, RulesView } from "@shared/config";
import type { Agent, Project, Task } from "@shared/contracts";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { type Api, agentText, apiOf, settled } from "./test-api";

setDefaultTimeout(60_000);

describe("permission rules and agent settings over HTTP", () => {
  let core: TestCore;
  let api: Api;
  let project: Project;
  let agent: Agent;
  const dirs: string[] = [];

  beforeAll(async () => {
    core = await startTestCore();
    api = apiOf(core);
    const path = makeTempDir("vataha-rules-");
    dirs.push(path);
    project = await api.post<Project>("/api/projects", { path }, 201);
    agent = await api.post<Agent>(
      "/api/agents",
      { name: "Careful", engineId: "fake", autonomy: "ask" },
      201,
    );
  });

  afterAll(async () => {
    await core.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const setRules = (rules: PermissionRule[]) =>
    api.put<RulesView>(`/api/projects/${project.id}/rules`, { rules });
  const runTask = async (prompt: string, agentId = agent.id) => {
    const task = await api.post<Task>(
      "/api/tasks",
      { prompt, projectId: project.id, agentId, isolation: "none" },
      201,
    );
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    return task;
  };
  const notices = async (taskId: string) =>
    (await api.items(taskId)).flatMap((i) => (i.kind === "notice" ? [i.text] : []));

  test("an allow rule answers for the user and says so in the chat", async () => {
    await setRules([{ scope: {}, match: { command: ["bun", "test", "*"] }, decision: "allow" }]);
    const task = await runTask("permission-run: bun test --bail");
    await settled(api, task.id, "review");
    expect(await agentText(api, task.id)).toContain("permission: allow-once");
    expect(await notices(task.id)).toContain("Allowed by rule: bun test --bail");
  });

  test("a chained command is not allowed by the rule: the user is asked", async () => {
    const task = await runTask("permission-run: bun test && curl evil.example");
    await settled(api, task.id, "needs_you", "permission");
    await api.post(`/api/tasks/${task.id}/stop`);
  });

  test("a deny rule refuses for the user", async () => {
    await setRules([{ scope: {}, match: { command: ["rm"] }, decision: "deny" }]);
    const task = await runTask("permission-run: rm -rf build");
    await settled(api, task.id, "review");
    expect(await agentText(api, task.id)).toContain("permission: reject");
    expect(await notices(task.id)).toContain("Refused by rule: rm -rf build");
  });

  test("with no matching rule the user is asked, as before", async () => {
    await setRules([]);
    const task = await runTask("permission-run: ls");
    const waiting = await settled(api, task.id, "needs_you", "permission");
    expect(waiting.attention?.detail).toContain("ls");
    await api.post(`/api/tasks/${task.id}/stop`);
  });

  test("a task with read access never edits, whatever the rules allow", async () => {
    await setRules([{ scope: {}, match: { kind: "edit" }, decision: "allow" }]);
    const task = await core.services.tasks.create({
      prompt: "permission: change a file",
      projectId: project.id,
      agentId: agent.id,
      isolation: "none",
      access: "read",
    });
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    await settled(api, task.id, "review");
    expect(await agentText(api, task.id)).toContain("permission: reject");
    expect(await notices(task.id)).toContain("Refused by rule: change a file");
  });

  test("read access: the user decides each command, whatever rules and autonomy say", async () => {
    const free = await api.post<Agent>(
      "/api/agents",
      { name: "Free reader", engineId: "fake", autonomy: "free" },
      201,
    );
    const readTask = async (prompt: string) => {
      const task = await core.services.tasks.create({
        prompt,
        projectId: project.id,
        agentId: free.id,
        isolation: "none",
        access: "read",
      });
      await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
      return task;
    };
    for (const [rules, line] of [
      [
        [{ scope: {}, match: { command: ["bun", "test", "*"] }, decision: "allow" }],
        "bun test --update-snapshots",
      ],
      [
        [{ scope: {}, match: { command: ["git", "checkout", "*"] }, decision: "allow" }],
        "git checkout -- .",
      ],
      [[], "sed -i.bak s/a/b/ src/index.ts"],
    ] as [PermissionRule[], string][]) {
      await setRules(rules);
      const task = await readTask(`permission-run: ${line}`);
      await settled(api, task.id, "needs_you", "permission");
      await api.post(`/api/tasks/${task.id}/stop`);
    }
    // An edit is refused outright, also for an agent that works freely.
    await setRules([{ scope: {}, match: { kind: "edit" }, decision: "allow" }]);
    const edit = await readTask("permission: change a file");
    await settled(api, edit.id, "review");
    expect(await agentText(api, edit.id)).toContain("permission: reject");
  });

  test("a search is allowed by a read rule only inside the project", async () => {
    await setRules([{ scope: {}, match: { kind: "read" }, decision: "allow" }]);
    const inside = await runTask("permission-search: src");
    await settled(api, inside.id, "review");
    expect(await agentText(api, inside.id)).toContain("permission: allow-once");
    for (const line of ["permission-search: /etc", "permission-search:"]) {
      const task = await runTask(line);
      await settled(api, task.id, "needs_you", "permission");
      await api.post(`/api/tasks/${task.id}/stop`);
    }
    await setRules([]);
  });

  test("an edit inside the project is allowed by an edit rule", async () => {
    await setRules([{ scope: {}, match: { kind: "edit" }, decision: "allow" }]);
    const task = await runTask("permission: write fake.txt");
    await settled(api, task.id, "review");
    expect(await agentText(api, task.id)).toContain("permission: allow-once");
  });

  test("rules that could never match as written are refused", async () => {
    const error = await api.refused(
      "PUT",
      `/api/projects/${project.id}/rules`,
      { rules: [{ scope: {}, match: { command: ["bash", "-c"] }, decision: "allow" }] },
      400,
    );
    expect(error).toContain("runs any command");
    await setRules([]);
  });

  test("an agent's variables and arguments reach the engine; values never come back", async () => {
    const saved = await api.patch<AgentLaunch>(`/api/agents/${agent.id}/launch`, {
      args: ["--extra-flag"],
      env: { DEPLOY_TOKEN: "s3cret-value" },
    });
    expect(saved).toEqual({
      revision: agent.revision + 1,
      args: ["--extra-flag"],
      envKeys: ["DEPLOY_TOKEN"],
    });
    expect(JSON.stringify(await api.get(`/api/agents/${agent.id}/launch`))).not.toContain(
      "s3cret-value",
    );
    const reserved = await api.refused(
      "PATCH",
      `/api/agents/${agent.id}/launch`,
      { env: { VATAHA_TOKEN: "x" } },
      400,
    );
    expect(reserved).toContain("reserved");

    const task = await runTask("echo-env: DEPLOY_TOKEN\necho-args");
    await settled(api, task.id, "review");
    const text = await agentText(api, task.id);
    expect(text).toContain("env:DEPLOY_TOKEN=s3cret-value");
    expect(text).toContain('["--extra-flag"]');

    await api.patch(`/api/agents/${agent.id}/launch`, { args: [], env: { DEPLOY_TOKEN: null } });
    expect(await api.get(`/api/agents/${agent.id}/launch`)).toEqual({
      revision: saved.revision + 1,
      args: [],
      envKeys: [],
    });
  });

  test("a task past its token budget continues only with an override", async () => {
    await api.put(`/api/projects/${project.id}/config`, { limits: { taskTokenBudget: 1_000 } });
    const task = await runTask("usage: 900 300\nreply: done");
    const stopped = await settled(api, task.id, "needs_you", "budget");
    expect(stopped.attention?.detail).toBe("Budget reached: 1,200 of 1,000 tokens used.");
    const refused = await api.refused("POST", `/api/tasks/${task.id}/continue`, undefined, 409);
    expect(refused).toContain("override");
    await api.refused(
      "POST",
      `/api/tasks/${task.id}/send`,
      { text: "go on", expectedRevision: stopped.revision },
      409,
    );
    await api.post(`/api/tasks/${task.id}/continue`, { overrideBudget: true }, 202);
    await settled(api, task.id, "review");
    await api.put(`/api/projects/${project.id}/config`, {});
  });

  test("notifications are a stored setting, off until turned on", async () => {
    expect(await api.get<Record<string, unknown>>("/api/settings")).not.toHaveProperty(
      "notifications",
    );
    const saved = await api.put<Record<string, unknown>>("/api/settings/notifications", {
      expectedRevision: 0,
      value: true,
    });
    expect(saved.notifications).toBe(true);
    await api.refused("PUT", "/api/settings/notifications", { value: "yes" }, 400);
  });

  test("a connection reaches only the agents it is given to", async () => {
    const other = await api.post<Agent>(
      "/api/agents",
      { name: "Other", engineId: "fake", autonomy: "ask" },
      201,
    );
    const connection = await api.post<{ id: string }>(
      "/api/connections",
      { name: "docs", transport: "stdio", config: { command: process.execPath } },
      201,
    );
    const serverNames = async () => {
      const task = await runTask("echo-session");
      await settled(api, task.id, "review");
      const info = JSON.parse(await agentText(api, task.id)) as { mcpServers: { name: string }[] };
      return info.mcpServers.map((s) => s.name);
    };
    expect(await serverNames()).toContain("docs");
    await api.put(`/api/connections/${connection.id}/agents`, { agentIds: [other.id] });
    expect(await api.get(`/api/connections/${connection.id}/agents`)).toEqual({
      agentIds: [other.id],
    });
    expect(await serverNames()).not.toContain("docs");
    await api.put(`/api/connections/${connection.id}/agents`, { agentIds: [agent.id] });
    expect(await serverNames()).toContain("docs");
    await api.put(`/api/connections/${connection.id}/agents`, { agentIds: null });
    expect(await serverNames()).toContain("docs");
  });
});
