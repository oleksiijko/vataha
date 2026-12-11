import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discoveredSkillsSchema, type Engine, engineSchema } from "@shared/contracts";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { discoverSkills } from "./skills";

let core: TestCore;
let fake: Engine;
const home = makeTempDir("vataha-skill-home-");
const project = makeTempDir("vataha-skill-project-");
beforeAll(async () => {
  core = await startTestCore();
  const engines = engineSchema.array().parse(await (await core.api("/api/engines")).json());
  const first = engines[0];
  if (!first) throw new Error("Missing fake engine");
  fake = first;
});
afterAll(async () => {
  await core.dispose();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});
function skill(root: string, folder: string, text: string) {
  const path = join(root, folder);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "SKILL.md"), text);
}
test("user and project skills are discovered, project names win, malformed files are reported", async () => {
  skill(home, ".claude/skills/review", "---\ndescription: User review\n---\nInstructions");
  skill(home, ".claude/skills/user-only", "---\ndescription: User only\n---\n");
  skill(project, ".claude/skills/review", "---\ndescription: Project review\n---\n");
  skill(project, ".claude/skills/invalid", "---\ndescription: [unterminated\n---\n");
  const result = await discoverSkills({ ...fake, id: "claude-code" }, project, home);
  expect(result.skills).toEqual([
    { name: "review", source: "project", description: "Project review" },
    { name: "user-only", source: "user", description: "User only" },
  ]);
  expect(result.warnings).toHaveLength(1);
  expect((await discoverSkills({ ...fake, id: "unknown" }, project, home)).supported).toBe(false);
});
test("Codex includes shared agent skills, legacy skills and system skills", async () => {
  skill(home, ".agents/skills/shared", "---\ndescription: Shared\n---\n");
  skill(home, ".codex/skills/.system/system-skill", "System skill");
  skill(project, ".codex/skills/local", "Local skill");
  const result = await discoverSkills({ ...fake, id: "codex" }, project, home);
  expect(result.skills.map((item) => [item.name, item.source])).toEqual([
    ["local", "project"],
    ["shared", "user"],
    ["system-skill", "builtin"],
  ]);
});
test("fake discovery is independent of user configuration and routes validate projects", async () => {
  const response = await core.api(`/api/engines/${fake.id}/skills`);
  expect(response.status).toBe(200);
  expect(discoveredSkillsSchema.parse(await response.json()).skills[0]?.name).toBe(
    "fixture-review",
  );
  expect((await core.api(`/api/engines/${fake.id}/skills?projectId=000000000000`)).status).toBe(
    404,
  );
});
