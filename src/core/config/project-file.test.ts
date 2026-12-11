// The project file `.vataha/project.json` and the configuration it carries (section 19),
// through the HTTP API with the fake engine and real temporary git repositories.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type ConfigReview, DELETED_FILE_HASH, type ProjectConfigView } from "@shared/config";
import type { Agent, Item, Project, Task } from "@shared/contracts";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { makeRepo } from "../workspaces/test-repo";
import { copyMatchingFiles, copyPlanned, planCopies } from "./copy-files";
import { readProjectFile } from "./project-file";
import { type Api, agentText, apiOf, settled } from "./test-api";

setDefaultTimeout(60_000);

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("the project file", () => {
  let core: TestCore;
  let api: Api;
  let project: Project;
  let file: string;

  beforeAll(async () => {
    core = await startTestCore();
    api = apiOf(core);
    const repo = await makeRepo();
    dirs.push(repo);
    project = await api.post<Project>("/api/projects", { path: repo }, 201);
    file = join(project.path, ".vataha", "project.json");
  });
  afterAll(() => core.dispose());

  const view = () => api.get<ProjectConfigView>(`/api/projects/${project.id}/config`);
  const writeFile = (content: unknown) => {
    mkdirSync(join(project.path, ".vataha"), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  };
  const decide = (hash: string, decision: "approve" | "dismiss") =>
    api.post<ProjectConfigView>(`/api/projects/${project.id}/config/approve`, { hash, decision });

  test("a first file is ignored and waits for review as plain rows", async () => {
    expect((await view()).file.state).toBe("missing");
    writeFile({
      checkCommand: "bun test",
      limits: { maxWorkingTasks: 2 },
      instructions: "Be brief.",
    });
    const pending = await view();
    expect(pending.source).toBe("database");
    expect(pending.file.state).toBe("pending");
    expect(pending.effective.checkCommand).toBeNull();
    expect(pending.effective.limits.maxWorkingTasks).toBe(4);
    expect(pending.review?.changes).toEqual([
      { field: "Check command", was: null, willBe: "bun test" },
      { field: "Instructions added to every task", was: null, willBe: "Be brief." },
      { field: "Tasks working at once", was: "4", willBe: "2" },
    ]);
    const reviews = await api.get<ConfigReview[]>("/api/config/reviews");
    expect(reviews.map((r) => r.projectId)).toEqual([project.id]);
  });

  test("approved, the file is the one source; Settings edits write it", async () => {
    const hash = (await view()).file.hash ?? "";
    const approved = await decide(hash, "approve");
    expect(approved).toMatchObject({ source: "file", file: { state: "approved" }, review: null });
    expect(approved.effective.checkCommand).toBe("bun test");
    expect(await api.get<ConfigReview[]>("/api/config/reviews")).toEqual([]);

    // The commands live in the file now; the project's own row cannot change them.
    const locked = await api.refused(
      "PATCH",
      `/api/projects/${project.id}`,
      { checkCommand: "npm test" },
      409,
    );
    expect(locked).toContain("project.json");

    const saved = await api.put<ProjectConfigView>(`/api/projects/${project.id}/config`, {
      checkCommand: "bun test",
      limits: { maxWorkingTasks: 3 },
    });
    expect(saved).toMatchObject({ source: "file", file: { state: "approved" } });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      checkCommand: "bun test",
      limits: { maxWorkingTasks: 3 },
    });
    expect(saved.effective.instructions).toBe("");
  });

  test("a changed file waits for review; the approved version stays in use", async () => {
    const before = await view();
    writeFile({ checkCommand: "rm -rf / && bun test", limits: { maxWorkingTasks: 3 } });
    const changed = await view();
    expect(changed).toMatchObject({ source: "file", file: { state: "pending" } });
    expect(changed.effective.checkCommand).toBe("bun test");
    expect(changed.review?.changes).toEqual([
      { field: "Check command", was: "bun test", willBe: "rm -rf / && bun test" },
    ]);
    // Settings cannot overwrite a file the user has not seen.
    await api.refused("PUT", `/api/projects/${project.id}/config`, {}, 409);
    // A decision about an older version is refused.
    await api.refused(
      "POST",
      `/api/projects/${project.id}/config/approve`,
      { hash: before.file.hash, decision: "approve" },
      409,
    );

    const dismissed = await decide(changed.file.hash ?? "", "dismiss");
    expect(dismissed.file.state).toBe("dismissed");
    expect(dismissed.effective.checkCommand).toBe("bun test");
    expect(dismissed.review).toBeNull();
    expect(await api.get<ConfigReview[]>("/api/config/reviews")).toEqual([]);
  });

  test("a file that does not fit the schema can only be dismissed", async () => {
    for (const bad of [
      "{ not json",
      { checkComand: "typo" },
      { limits: { maxWorkingTasks: 0 } },
      { branchTemplate: "{slug}" },
      { copyFiles: ["../outside"] },
      { rules: [{ match: { command: ["bash", "-c"] }, decision: "allow" }] },
    ]) {
      writeFile(bad);
      const invalid = await view();
      expect(invalid.file.state).toBe("invalid");
      expect(invalid.review?.problem).toBeTruthy();
      expect(invalid.effective.checkCommand).toBe("bun test");
      await api.refused(
        "POST",
        `/api/projects/${project.id}/config/approve`,
        { hash: invalid.file.hash, decision: "approve" },
        409,
      );
    }
    const dismissed = await decide((await view()).file.hash ?? "", "dismiss");
    expect(dismissed.file.state).toBe("dismissed");
  });

  test("save to repository writes the database configuration into a new file", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const other = await api.post<Project>("/api/projects", { path: repo }, 201);
    await api.put(`/api/projects/${other.id}/config`, {
      setupCommand: "bun install",
      copyFiles: [".env"],
    });
    await api.put(`/api/projects/${other.id}/rules`, {
      rules: [{ match: { command: ["bun", "test"] }, decision: "allow" }],
    });
    const saved = await api.post<ProjectConfigView>(`/api/projects/${other.id}/config/save`);
    expect(saved).toMatchObject({ source: "file", file: { state: "approved" } });
    expect(JSON.parse(readFileSync(join(repo, ".vataha", "project.json"), "utf8"))).toEqual({
      setupCommand: "bun install",
      copyFiles: [".env"],
      rules: [{ scope: {}, match: { command: ["bun", "test"] }, decision: "allow" }],
    });
    await api.refused("POST", `/api/projects/${other.id}/config/save`, undefined, 409);
  });
});

describe("worktree settings in a real repository", () => {
  let core: TestCore;
  let api: Api;
  let project: Project;
  let builder: Agent;
  let outside: string;

  beforeAll(async () => {
    core = await startTestCore();
    api = apiOf(core);
    const repo = await makeRepo({ "README.md": "hi\n", ".gitignore": ".env*\nsecrets/\n" });
    outside = makeTempDir("vataha-outside-");
    dirs.push(repo, outside);
    writeFileSync(join(repo, ".env"), "TOKEN=1\n");
    writeFileSync(join(repo, ".env.local"), "LOCAL=1\n");
    mkdirSync(join(repo, "secrets"));
    writeFileSync(join(repo, "secrets", "key.txt"), "k\n");
    writeFileSync(join(outside, "stolen.txt"), "outside\n");
    project = await api.post<Project>("/api/projects", { path: repo }, 201);
    builder = await api.post<Agent>("/api/agents", { name: "Builder", engineId: "fake" }, 201);
  });
  afterAll(() => core.dispose());

  test("copyFiles, the branch template, instructions and the default agent apply", async () => {
    // The agent used last would be picked without a default agent.
    const other = await api.post<Agent>("/api/agents", { name: "Other", engineId: "fake" }, 201);
    await api.post(
      "/api/tasks",
      { prompt: "x", projectId: project.id, agentId: other.id, isolation: "none" },
      201,
    );
    let linked = true;
    try {
      symlinkSync(join(outside, "stolen.txt"), join(project.path, ".env.link"));
    } catch {
      linked = false; // Windows without the right to create symlinks.
    }
    // The instructions reach every task's engine: no character a preview cannot show.
    const hidden = await api.refused(
      "PUT",
      `/api/projects/${project.id}/config`,
      { instructions: "Answer in French.\u202e" },
      400,
    );
    expect(hidden).toContain("Remove the invisible character U+202E (right-to-left override)");
    await api.put(`/api/projects/${project.id}/config`, {
      copyFiles: [".env*", "secrets/**", "missing.txt"],
      branchTemplate: "feature/{slug}-{id}",
      instructions: "Answer in French.",
      defaultAgent: "builder",
    });

    const task = await api.post<Task>(
      "/api/tasks",
      { prompt: "echo-prompt", projectId: project.id },
      201,
    );
    expect(task.agentId).toBe(builder.id);
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    const done = await settled(api, task.id, "review");

    expect(done.branch).toMatch(/^feature\/echo-prompt-[0-9a-z]+$/);
    const tree = done.worktreePath ?? "";
    expect(readFileSync(join(tree, ".env"), "utf8")).toBe("TOKEN=1\n");
    expect(readFileSync(join(tree, ".env.local"), "utf8")).toBe("LOCAL=1\n");
    expect(readFileSync(join(tree, "secrets", "key.txt"), "utf8")).toBe("k\n");
    expect(existsSync(join(tree, ".env.link"))).toBe(false);

    // After the preamble, ahead of the task's prompt (the fake engine joins blocks with " | ").
    const echo = await agentText(api, task.id);
    expect(echo).toContain("\n\nInstructions for this project:\nAnswer in French.");
    expect(echo.endsWith(" | echo-prompt")).toBe(true);
    const notices = (await api.items(task.id)).flatMap((i: Item) =>
      i.kind === "notice" ? [i.text] : [],
    );
    const copiedNotice = notices.find((n) => n.startsWith("Copied into the worktree:")) ?? "";
    expect(copiedNotice).toContain(".env.local");
    if (linked) expect(copiedNotice).toContain("Not copied: .env.link");
  });

  test("branch templates that could make an unsafe branch are refused", async () => {
    for (const template of [
      "{slug}",
      "../{id}",
      "a b {id}",
      "x/{other}-{id}",
      "-{id}",
      "{id}.lock",
      "a//{id}",
    ]) {
      await api.refused(
        "PUT",
        `/api/projects/${project.id}/config`,
        { branchTemplate: template },
        400,
      );
    }
  });
});

describe("readProjectFile", () => {
  // Review item 9, from the reviewer's pf.ts.
  test("never reads through a linked .vataha folder", () => {
    const base = makeTempDir("vataha-pf-");
    dirs.push(base);
    const proj = join(base, "proj");
    const elsewhere = join(base, "elsewhere", ".vataha");
    mkdirSync(proj);
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "project.json"), JSON.stringify({ setupCommand: "echo away" }));
    symlinkSync(elsewhere, join(proj, ".vataha"), "junction");
    expect(readProjectFile({ path: proj })).toMatchObject({
      state: "present",
      file: null,
      problem: ".vataha must be a folder in the project, not a link.",
    });
  });
});

describe("copyMatchingFiles", () => {
  test("never follows a link out of the project, nor writes through one", () => {
    const from = makeTempDir("vataha-copy-from-");
    const to = makeTempDir("vataha-copy-to-");
    const away = makeTempDir("vataha-copy-away-");
    dirs.push(from, to, away);
    writeFileSync(join(from, "a.env"), "a");
    writeFileSync(join(away, "b.env"), "b");
    mkdirSync(join(from, "sub"));
    writeFileSync(join(from, "sub", "c.env"), "c");
    // A folder in the worktree that points elsewhere: nothing may be written through it.
    symlinkSync(away, join(to, "sub"), "junction");
    symlinkSync(away, join(from, "linked"), "junction");
    const result = copyMatchingFiles(from, to, ["**/*.env"]);
    expect(result.copied).toEqual(["a.env"]);
    expect(result.skipped.map((s) => s.path).sort()).toEqual(["sub/c.env"]);
    expect(readFileSync(join(away, "b.env"), "utf8")).toBe("b");
    expect(existsSync(join(away, "c.env"))).toBe(false);
  });

  // Review item 8: the reviewer's copyrace.ts swaps a planned file for a link between the
  // check and the copy; here the swap happens between the two halves.
  test("a source swapped after planning is not copied", () => {
    const from = makeTempDir("vataha-copy-from-");
    const to = makeTempDir("vataha-copy-to-");
    const away = makeTempDir("vataha-copy-away-");
    dirs.push(from, to, away);
    writeFileSync(join(away, "secret.txt"), "SECRET-OUTSIDE-PROJECT");
    for (const name of ["link.env", "other.env", "kept.env"]) writeFileSync(join(from, name), "x");
    const plan = planCopies(from, ["*.env"]);
    symlinkSync(join(away, "secret.txt"), join(from, "swap.lnk"));
    renameSync(join(from, "swap.lnk"), join(from, "link.env"));
    writeFileSync(join(from, "new.tmp"), "another file");
    renameSync(join(from, "new.tmp"), join(from, "other.env"));
    const result = copyPlanned(plan, to);
    expect(result.copied).toEqual(["kept.env"]);
    expect(result.skipped).toEqual([
      { path: "link.env", reason: "it changed while it was being copied" },
      { path: "other.env", reason: "it changed while it was being copied" },
    ]);
    expect(existsSync(join(to, "link.env"))).toBe(false);
  });

  test("the size cap holds for the bytes actually read", () => {
    const from = makeTempDir("vataha-copy-from-");
    const to = makeTempDir("vataha-copy-to-");
    dirs.push(from, to);
    writeFileSync(join(from, "a.env"), "small");
    writeFileSync(join(from, "b.env"), "small");
    const plan = planCopies(from, ["*.env"]);
    appendFileSync(join(from, "b.env"), "x".repeat(200_000));
    expect(() => copyPlanned(plan, to, 100_000)).toThrow("Narrow the patterns");
    expect(readFileSync(join(to, "a.env"), "utf8")).toBe("small");
    expect(existsSync(join(to, "b.env"))).toBe(false);
  });

  test("a copy keeps the source's permissions", () => {
    if (process.platform === "win32") return;
    const from = makeTempDir("vataha-copy-from-");
    const to = makeTempDir("vataha-copy-to-");
    dirs.push(from, to);
    writeFileSync(join(from, ".env"), "TOKEN=1", { mode: 0o600 });
    copyMatchingFiles(from, to, [".env"]);
    expect(statSync(join(to, ".env")).mode & 0o777).toBe(0o600);
  });

  test("existing files are kept", () => {
    const from = makeTempDir("vataha-copy-from-");
    const to = makeTempDir("vataha-copy-to-");
    dirs.push(from, to);
    writeFileSync(join(from, ".env"), "new");
    writeFileSync(join(to, ".env"), "old");
    const result = copyMatchingFiles(from, to, [".env"]);
    expect(result.copied).toEqual([]);
    expect(readFileSync(join(to, ".env"), "utf8")).toBe("old");
  });
});

describe("a deleted approved file (review item 7)", () => {
  let core: TestCore;
  let api: Api;
  beforeAll(async () => {
    core = await startTestCore();
    api = apiOf(core);
  });
  afterAll(() => core.dispose());

  test("stays in force until the user confirms the deletion", async () => {
    const folder = makeTempDir("vataha-deleted-");
    dirs.push(folder);
    const project = await api.post<Project>("/api/projects", { path: folder }, 201);
    const file = join(folder, ".vataha", "project.json");
    const content = JSON.stringify({
      limits: { taskTokenBudget: 1000 },
      rules: [{ scope: {}, match: { command: ["rm"] }, decision: "deny" }],
    });
    mkdirSync(join(folder, ".vataha"));
    writeFileSync(file, content);
    const view = () => api.get<ProjectConfigView>(`/api/projects/${project.id}/config`);
    const decide = (hash: string, decision: "approve" | "dismiss") =>
      api.post<ProjectConfigView>(`/api/projects/${project.id}/config/approve`, {
        hash,
        decision,
      });
    await decide((await view()).file.hash ?? "", "approve");

    rmSync(file);
    const deleted = await view();
    expect(deleted).toMatchObject({ source: "file", file: { state: "deleted" } });
    expect(deleted.effective.limits.taskTokenBudget).toBe(1000);
    expect(deleted.effective.rules).toHaveLength(1);
    expect(deleted.review).toMatchObject({ deleted: true, hash: DELETED_FILE_HASH, problem: null });
    expect(deleted.review?.changes).toEqual([
      { field: "Token budget per task", was: "1,000 tokens", willBe: "off" },
      { field: "Rules", was: "1. Removed: Refuse the command `rm` for every agent", willBe: null },
    ]);
    expect((await api.get<ConfigReview[]>("/api/config/reviews")).map((r) => r.deleted)).toEqual([
      true,
    ]);
    expect(await api.refused("PUT", `/api/projects/${project.id}/config`, {}, 409)).toContain(
      "was deleted",
    );

    // Dismissed: the approved version stays; the same file back and deleted again asks again.
    const kept = await decide(DELETED_FILE_HASH, "dismiss");
    expect(kept).toMatchObject({ source: "file", file: { state: "deleted" }, review: null });
    expect(kept.effective.rules).toHaveLength(1);
    writeFileSync(file, content);
    expect((await view()).file.state).toBe("approved");
    rmSync(file);
    expect((await view()).review?.deleted).toBe(true);

    const confirmed = await decide(DELETED_FILE_HASH, "approve");
    expect(confirmed).toMatchObject({
      source: "database",
      file: { state: "missing" },
      review: null,
    });
    expect(confirmed.effective.rules).toEqual([]);
    expect(confirmed.effective.limits.taskTokenBudget).toBeNull();
  });
});
