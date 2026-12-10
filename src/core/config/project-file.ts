// The project file `.vataha/project.json` and the effective configuration of a project
// (docs/ARCHITECTURE.md, section 19): reading and writing the file, filling in defaults,
// and the plain rows a review shows.

import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ConfigChange,
  LIMIT_KEYS,
  LIMIT_LABELS,
  type LimitKey,
  type Limits,
  type PermissionRule,
  PROJECT_FILE_PATH,
  type ProjectFile,
  type ProjectSettings,
  projectFileSchema,
} from "@shared/config";
import type { Project } from "@shared/contracts";
import { DEFAULT_LIMITS, PROJECT_FILE_MAX_BYTES } from "@shared/limits";
import { z } from "zod";
import { ruleProblem } from "../policy/policy";

export const projectFilePath = (project: Pick<Project, "path">) =>
  join(project.path, ...PROJECT_FILE_PATH.split("/"));

export const hashOf = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** A project file checked against the schema and the rule checks of the policy. */
export function parseProjectFile(
  value: unknown,
): { ok: true; file: ProjectFile } | { ok: false; problem: string } {
  const parsed = projectFileSchema.safeParse(value);
  if (!parsed.success) return { ok: false, problem: z.prettifyError(parsed.error) };
  const rules = parsed.data.rules ?? [];
  for (const [i, rule] of rules.entries()) {
    const problem = ruleProblem(rule);
    if (problem) return { ok: false, problem: `Rule ${i + 1}: ${problem}` };
  }
  return { ok: true, file: parsed.data };
}

export type FileOnDisk =
  | { state: "missing" }
  | { state: "present"; hash: string; file: ProjectFile | null; problem: string | null };

/** Reads the project file. It must be a regular file (not a symlink) of at most 256 KB. */
export function readProjectFile(project: Pick<Project, "path">): FileOnDisk {
  const path = projectFilePath(project);
  try {
    if (lstatSync(dirname(path)).isSymbolicLink()) {
      return {
        state: "present",
        hash: hashOf("folder is a link"),
        file: null,
        problem: ".vataha must be a folder in the project, not a link.",
      };
    }
  } catch {
    // Missing or unreadable: the checks of the file below say which.
  }
  let size: number;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) {
      return {
        state: "present",
        hash: hashOf(`not a file: ${stat.mode}`),
        file: null,
        problem: `${PROJECT_FILE_PATH} must be a regular file, not a link or a folder.`,
      };
    }
    size = stat.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return {
      state: "present",
      hash: hashOf(`unreadable: ${(error as Error).message}`),
      file: null,
      problem: `${PROJECT_FILE_PATH} could not be read.`,
    };
  }
  if (size > PROJECT_FILE_MAX_BYTES) {
    return {
      state: "present",
      hash: hashOf(`too large: ${size}`),
      file: null,
      problem: `${PROJECT_FILE_PATH} is larger than ${PROJECT_FILE_MAX_BYTES / 1024} KB.`,
    };
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return {
      state: "present",
      hash: hashOf("unreadable"),
      file: null,
      problem: `${PROJECT_FILE_PATH} could not be read.`,
    };
  }
  const hash = hashOf(bytes);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return {
      state: "present",
      hash,
      file: null,
      problem: `${PROJECT_FILE_PATH} is not valid JSON.`,
    };
  }
  const parsed = parseProjectFile(json);
  return parsed.ok
    ? { state: "present", hash, file: parsed.file, problem: null }
    : { state: "present", hash, file: null, problem: parsed.problem };
}

/** The file's text: keys in a fixed order, two-space indents, a final newline. */
export function serializeProjectFile(file: ProjectFile): string {
  const ordered: ProjectFile = {
    setupCommand: file.setupCommand,
    checkCommand: file.checkCommand,
    copyFiles: file.copyFiles,
    branchTemplate: file.branchTemplate,
    defaultAgent: file.defaultAgent,
    instructions: file.instructions,
    limits: file.limits,
    rules: file.rules,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/**
 * Writes the project file through a temporary file and a rename, so a reader never sees half
 * of it. Refuses when `.vataha` or the file is a symlink: the write must stay in the project.
 */
export function writeProjectFile(project: Pick<Project, "path">, text: string): string {
  const dir = join(project.path, ".vataha");
  const path = projectFilePath(project);
  for (const target of [dir, path]) {
    try {
      if (lstatSync(target).isSymbolicLink()) {
        throw new Error(
          `${target} is a symlink; Vataha writes the project file only in the project.`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.project.json.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return hashOf(text);
}

// ─── Effective configuration ─────────────────────────────────────────────────────────────

/** A configuration with every default filled in. Commands come from wherever the source keeps them. */
export function settingsOf(file: ProjectFile): ProjectSettings {
  const limits: Limits = { ...DEFAULT_LIMITS };
  for (const key of LIMIT_KEYS) {
    const value = file.limits?.[key];
    if (value !== undefined) (limits as Record<LimitKey, number | null>)[key] = value;
  }
  return {
    setupCommand: file.setupCommand ?? null,
    checkCommand: file.checkCommand ?? null,
    copyFiles: file.copyFiles ?? [],
    branchTemplate: file.branchTemplate ?? null,
    defaultAgent: file.defaultAgent ?? null,
    instructions: file.instructions ?? "",
    limits,
    rules: file.rules ?? [],
  };
}

/** A project's settings when it has no configuration at all: today's behaviour. */
export const defaultSettings = (project: Pick<Project, "setupCommand" | "checkCommand">) =>
  settingsOf({
    ...(project.setupCommand !== null ? { setupCommand: project.setupCommand } : {}),
    ...(project.checkCommand !== null ? { checkCommand: project.checkCommand } : {}),
  });

// ─── Review rows ─────────────────────────────────────────────────────────────────────────

const MINUTE_MS = 60_000;

export function formatLimit(key: LimitKey, value: number | null): string {
  if (value === null) return "off";
  if (key === "checkTimeoutMs") {
    return value % MINUTE_MS === 0 ? `${value / MINUTE_MS} min` : `${Math.round(value / 1000)} s`;
  }
  if (key === "taskTokenBudget") return `${value.toLocaleString("en-US")} tokens`;
  return String(value);
}

/** One sentence per rule, for the review card and the rule list. */
export function describeRule(rule: PermissionRule): string {
  const verb = { allow: "Allow", deny: "Refuse", ask: "Ask about" }[rule.decision];
  const { kind, command, path } = rule.match;
  const what: string[] = [];
  if (command?.at(-1) === "*") {
    what.push(`the command \`${command.slice(0, -1).join(" ")}\` with any arguments after it`);
  } else if (command) what.push(`the command \`${command.join(" ")}\``);
  else if (kind) what.push(`${kind} requests`);
  else what.push("every request");
  if (command && kind) what.push(`(${kind})`);
  if (path) what.push(`on ${path}`);
  const who = rule.scope.agent ? `for ${rule.scope.agent}` : "for every agent";
  return `${verb} ${what.join(" ")} ${who}`;
}

/** What approving changes, field by field. Unchanged fields are left out. */
export function reviewChanges(before: ProjectSettings, after: ProjectSettings): ConfigChange[] {
  const changes: ConfigChange[] = [];
  const text = (field: string, was: string | null, willBe: string | null) => {
    if (was !== willBe) changes.push({ field, was, willBe });
  };
  const list = (values: string[]) => (values.length > 0 ? values.join(", ") : null);
  text("Setup command", before.setupCommand, after.setupCommand);
  text("Check command", before.checkCommand, after.checkCommand);
  text("Files copied into new worktrees", list(before.copyFiles), list(after.copyFiles));
  text("Branch name template", before.branchTemplate, after.branchTemplate);
  text("Default agent", before.defaultAgent, after.defaultAgent);
  text("Instructions added to every task", before.instructions || null, after.instructions || null);
  for (const key of LIMIT_KEYS) {
    text(
      LIMIT_LABELS[key],
      formatLimit(key, before.limits[key]),
      formatLimit(key, after.limits[key]),
    );
  }
  const was = before.rules.map(describeRule);
  const willBe = after.rules.map(describeRule);
  for (const rule of was)
    if (!willBe.includes(rule)) changes.push({ field: "Rule", was: rule, willBe: null });
  for (const rule of willBe)
    if (!was.includes(rule)) changes.push({ field: "Rule", was: null, willBe: rule });
  if (
    changes.every((c) => c.field !== "Rule") &&
    JSON.stringify(before.rules) !== JSON.stringify(after.rules)
  ) {
    changes.push({ field: "Rule order", was: was.join("; "), willBe: willBe.join("; ") });
  }
  return changes;
}
