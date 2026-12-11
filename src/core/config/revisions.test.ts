import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { PermissionRule, ProjectConfigView, RulesView } from "@shared/config";
import type { NoteView, Project } from "@shared/contracts";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { type Api, apiOf } from "./test-api";

let core: TestCore;
let api: Api;
const folders: string[] = [];
beforeAll(async () => {
  core = await startTestCore();
  api = apiOf(core);
});
afterAll(async () => {
  await core.dispose();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
async function project() {
  const path = makeTempDir("vataha-revisions-");
  folders.push(path);
  return api.post<Project>("/api/projects", { path }, 201);
}
const conflict = "This changed since you opened it. Reload to see the latest.";
const deny: PermissionRule = {
  scope: {},
  match: { kind: "edit", path: "secret.txt" },
  decision: "deny",
};
const push: PermissionRule = {
  scope: {},
  match: { kind: "execute", command: ["git", "push", "*"] },
  decision: "deny",
};
const config = (p: Project) => api.get<ProjectConfigView>(`/api/projects/${p.id}/config`);
const rules = (p: Project) => api.get<RulesView>(`/api/projects/${p.id}/rules`);
const add = (p: Project, title = "Shared note") =>
  api.post<NoteView>(
    `/api/projects/${p.id}/notes`,
    { kind: "decision", title, body: "Original" },
    201,
  );

// The original proofs hold the UI write after its GET, commit another writer's change,
// then release the stale payload. These requests reproduce that ordering without timers.
test("a stale rules write cannot remove a new deny rule", async () => {
  const p = await project();
  await api.put(`/api/projects/${p.id}/rules`, {
    rules: [deny],
    expectedRevision: (await rules(p)).revision,
  });
  const seen = await rules(p);
  await api.put(`/api/projects/${p.id}/rules`, {
    rules: [deny, push],
    expectedRevision: seen.revision,
  });
  expect(
    await api.refused(
      "PUT",
      `/api/projects/${p.id}/rules`,
      { rules: [], expectedRevision: seen.revision },
      409,
    ),
  ).toBe(conflict);
  expect((await rules(p)).rules).toEqual([deny, push]);
});

test("a stale command edit cannot restore an older instruction", async () => {
  const p = await project();
  await api.put(`/api/projects/${p.id}/config`, {
    instructions: "Original instruction",
    expectedRevision: (await config(p)).revision,
  });
  const seen = await config(p);
  await api.put(`/api/projects/${p.id}/config`, {
    instructions: "New instruction from another tab",
    expectedRevision: seen.revision,
  });
  expect(
    await api.refused(
      "PUT",
      `/api/projects/${p.id}/config`,
      { ...seen.stored, checkCommand: "bun run check", expectedRevision: seen.revision },
      409,
    ),
  ).toBe(conflict);
  expect((await config(p)).stored).toEqual({ instructions: "New instruction from another tab" });
});

test("a stale note rename cannot restore an older body, or delete the correction", async () => {
  const p = await project();
  const seen = await add(p);
  await api.patch(`/api/notes/${seen.id}`, {
    body: "New agent correction",
    expectedRevision: seen.revision,
  });
  expect(
    await api.refused(
      "PATCH",
      `/api/notes/${seen.id}`,
      { title: "Renamed locally", body: seen.body, expectedRevision: seen.revision },
      409,
    ),
  ).toBe(conflict);
  expect(
    await api.refused("DELETE", `/api/notes/${seen.id}`, { expectedRevision: seen.revision }, 409),
  ).toBe(conflict);
  expect(await api.get<NoteView[]>(`/api/projects/${p.id}/notes`)).toMatchObject([
    { title: seen.title, body: "New agent correction" },
  ]);
});

test("adding a normalized duplicate title never replaces another writer's note", async () => {
  const p = await project();
  await add(p, "Straße layout");
  expect(
    await api.refused(
      "POST",
      `/api/projects/${p.id}/notes`,
      { kind: "decision", title: " STRASSE   LAYOUT ", body: "My new note" },
      409,
    ),
  ).toBe("A note with this title already exists.");
  expect(await api.get<NoteView[]>(`/api/projects/${p.id}/notes`)).toMatchObject([
    { title: "Straße layout", body: "Original" },
  ]);
});

test("configuration and rules share a persistent revision, including legacy command edits", async () => {
  const p = await project();
  const seen = await config(p);
  const changed = await api.put<ProjectConfigView>(`/api/projects/${p.id}/config`, {
    instructions: "Keep this",
    expectedRevision: seen.revision,
  });
  expect(changed.revision).toBeGreaterThan(seen.revision);
  expect((await rules(p)).revision).toBe(changed.revision);
  await api.patch(`/api/projects/${p.id}`, {
    checkCommand: "bun test",
    expectedRevision: changed.revision,
  });
  const latest = await config(p);
  expect(latest.revision).toBeGreaterThan(changed.revision);
  expect(
    await api.refused(
      "PUT",
      `/api/projects/${p.id}/rules`,
      { rules: [deny], expectedRevision: changed.revision },
      409,
    ),
  ).toBe(conflict);
  expect(
    await api.refused(
      "POST",
      `/api/projects/${p.id}/config/save`,
      { expectedRevision: changed.revision },
      409,
    ),
  ).toBe(conflict);
  expect((await config(p)).revision).toBe(latest.revision);
  expect((await config(p)).file.state).toBe("missing");
});

test("write routes require a revision instead of accepting an unguarded replacement", async () => {
  const p = await project();
  const note = await add(p);
  for (const [method, path, body] of [
    ["PUT", `/api/projects/${p.id}/config`, { instructions: "unguarded" }],
    ["PUT", `/api/projects/${p.id}/rules`, { rules: [] }],
    ["POST", `/api/projects/${p.id}/config/save`, {}],
    ["POST", `/api/projects/${p.id}/config/approve`, { hash: "0".repeat(64), decision: "approve" }],
    ["PATCH", `/api/projects/${p.id}`, { checkCommand: "bun test" }],
    ["PATCH", `/api/notes/${note.id}`, { body: "unguarded" }],
    ["DELETE", `/api/notes/${note.id}`, {}],
  ] as const) {
    const response = await core.api(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("expectedRevision");
  }
  expect((await config(p)).revision).toBe(0);
  expect(await api.get<NoteView[]>(`/api/projects/${p.id}/notes`)).toMatchObject([
    { body: "Original", revision: 1 },
  ]);
});

test("Agent edits, launch extras and deletion share one revision", async () => {
  const agent = await api.post<import("@shared/contracts").Agent>(
    "/api/agents",
    { name: "Revision reviewer", engineId: "fake" },
    201,
  );
  const edited = await api.patch<import("@shared/contracts").Agent>(`/api/agents/${agent.id}`, {
    instructions: "Keep this",
    skills: ["/review"],
    expectedRevision: agent.revision,
  });
  expect(edited.revision).toBe(agent.revision + 1);
  expect(edited.skills).toEqual(["review"]);
  expect(
    await api.refused(
      "PATCH",
      `/api/agents/${agent.id}`,
      { instructions: "Lost update", expectedRevision: agent.revision },
      409,
    ),
  ).toBe(conflict);
  expect(
    await api.refused(
      "DELETE",
      `/api/agents/${agent.id}`,
      { expectedRevision: agent.revision },
      409,
    ),
  ).toBe(conflict);
  expect(
    await api.refused(
      "PATCH",
      `/api/agents/${agent.id}/launch`,
      { args: ["--wrong"], expectedRevision: agent.revision },
      409,
    ),
  ).toBe(conflict);
  expect(
    (
      await core.api(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Missing revision" }),
      })
    ).status,
  ).toBe(400);
  const launch = await api.patch<import("@shared/config").AgentLaunch>(
    `/api/agents/${agent.id}/launch`,
    { args: ["--verbose"], expectedRevision: edited.revision },
  );
  expect(launch.revision).toBe(edited.revision + 1);
  expect(
    await api.refused(
      "PATCH",
      `/api/agents/${agent.id}`,
      { instructions: "Overwrite", expectedRevision: edited.revision },
      409,
    ),
  ).toBe(conflict);
});
