import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionRule, ProjectConfigView } from "@shared/config";
import type { Project } from "@shared/contracts";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { reviewChanges, reviewPolicy, settingsOf } from "./project-file";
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
  const path = makeTempDir("vataha-review-safety-");
  folders.push(path);
  return api.post<Project>("/api/projects", { path }, 201);
}

const deny: PermissionRule = {
  scope: {},
  match: { kind: "edit", path: "secret.txt" },
  decision: "deny",
};
const allow: PermissionRule = { scope: {}, match: { kind: "edit", path: "**" }, decision: "allow" };
const ask: PermissionRule = {
  scope: {},
  match: { kind: "execute", command: ["git", "status"] },
  decision: "ask",
};

test("ordered review rows retain unchanged rules and identify edits and removals", () => {
  const changed = { ...deny, decision: "ask" as const };
  expect(
    reviewChanges(
      settingsOf({ rules: [allow, deny, ask] }),
      settingsOf({ rules: [allow, changed] }),
    ),
  ).toEqual([
    {
      field: "Rules",
      was: "1. Kept: Allow edit requests on ** for every agent\n2. Changed: Refuse edit requests on secret.txt for every agent\n3. Removed: Ask about the command `git status` (execute) for every agent",
      willBe:
        "1. Kept: Allow edit requests on ** for every agent\n2. Changed: Ask about edit requests on secret.txt for every agent",
    },
  ]);
  expect(reviewChanges(settingsOf({ rules: [deny] }), settingsOf({ rules: [deny] }))).toEqual([]);
  expect(reviewPolicy([deny], [deny])).toBeNull();
});

test("policy summaries include scoped changes and command patterns", () => {
  const block: PermissionRule = {
    scope: {},
    match: { kind: "execute", command: ["git", "status"] },
    decision: "deny",
  };
  const permit: PermissionRule = { ...block, scope: { agent: "Mira" }, decision: "allow" };
  expect(reviewPolicy([block, permit], [permit, block])).toContain(
    "Running `git status` for Mira: was denied, now allowed.",
  );
  const repeated = reviewChanges(
    settingsOf({ rules: [deny, deny] }),
    settingsOf({ rules: [deny] }),
  );
  expect(repeated[0]?.was).toContain("1. Kept:");
  expect(repeated[0]?.was).toContain("2. Removed:");
});

test("a review exposes a permission-changing reorder even when another rule was added", async () => {
  const p = await project();
  await api.put(`/api/projects/${p.id}/rules`, { rules: [deny, allow] });
  mkdirSync(join(p.path, ".vataha"));
  writeFileSync(
    join(p.path, ".vataha/project.json"),
    JSON.stringify({ rules: [allow, deny, ask] }),
  );
  const { review } = await api.get<ProjectConfigView>(`/api/projects/${p.id}/config`);
  expect(review).toMatchObject({
    summary:
      "Rules are checked top to bottom; the first match decides. Editing `secret.txt`: was denied, now allowed.",
    changes: [
      {
        field: "Rules",
        was: "1. Moved: Refuse edit requests on secret.txt for every agent\n2. Moved: Allow edit requests on ** for every agent",
        willBe:
          "1. Moved: Allow edit requests on ** for every agent\n2. Moved: Refuse edit requests on secret.txt for every agent\n3. Added: Ask about the command `git status` (execute) for every agent",
      },
    ],
  });
});

test("approval cannot discard a deny rule added after the review was shown", async () => {
  const p = await project();
  const path = `/api/projects/${p.id}/config`;
  mkdirSync(join(p.path, ".vataha"));
  writeFileSync(join(p.path, ".vataha/project.json"), JSON.stringify({ checkCommand: "bun test" }));
  const shown = await api.get<ProjectConfigView>(path);
  expect(shown.review?.changes).toEqual([
    { field: "Check command", was: null, willBe: "bun test" },
  ]);
  await api.put(`/api/projects/${p.id}/rules`, { rules: [deny], expectedRevision: shown.revision });
  expect(
    await api.refused(
      "POST",
      `${path}/approve`,
      {
        hash: shown.review?.hash,
        expectedRevision: shown.revision,
        decision: "approve",
      },
      409,
    ),
  ).toBe("This changed since you opened it. Reload to see the latest.");
  const latest = await api.get<ProjectConfigView>(path);
  expect(latest.effective.rules).toEqual([deny]);
  expect(latest.effective.checkCommand).toBeNull();
  expect(latest.review).toMatchObject({ baselineRevision: latest.revision });
  expect(latest.review?.changes.find((change) => change.field === "Rules")?.was).toContain(
    "Removed:",
  );
  await api.post(`${path}/approve`, {
    hash: latest.review?.hash,
    expectedRevision: latest.revision,
    decision: "approve",
  });
  expect((await api.get<ProjectConfigView>(path)).effective.checkCommand).toBe("bun test");
});
