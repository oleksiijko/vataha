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
  ruleKindSchema,
} from "@shared/config";
import { describeRule, formatLimit } from "@shared/config-display";
import type { Project } from "@shared/contracts";
import { DEFAULT_LIMITS, PROJECT_FILE_MAX_BYTES } from "@shared/limits";
import { z } from "zod";
import { decide, ruleProblem } from "../policy/policy";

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
  if (JSON.stringify(before.rules) !== JSON.stringify(after.rules)) {
    changes.push(reviewRuleLists(before.rules, after.rules));
  }
  return changes;
}

/** Rules have no ids: pair exact copies first, then edits of the same scope and kind. */
function reviewRuleLists(before: PermissionRule[], after: PermissionRule[]): ConfigChange {
  const oldLabels = before.map(() => "Removed");
  const newLabels = after.map(() => "Added");
  for (const [index, rule] of before.entries()) {
    const next = after.findIndex(
      (candidate, i) =>
        newLabels[i] === "Added" && JSON.stringify(candidate) === JSON.stringify(rule),
    );
    if (next < 0) continue;
    oldLabels[index] = newLabels[next] = index === next ? "Kept" : "Moved";
  }
  for (const [index, rule] of before.entries()) {
    if (oldLabels[index] !== "Removed") continue;
    const next = after.findIndex(
      (candidate, i) =>
        newLabels[i] === "Added" &&
        candidate.scope.agent === rule.scope.agent &&
        candidate.match.kind === rule.match.kind,
    );
    if (next >= 0) oldLabels[index] = newLabels[next] = "Changed";
  }
  const lines = (rules: PermissionRule[], labels: string[]) =>
    rules.length
      ? rules.map((rule, i) => `${i + 1}. ${labels[i]}: ${describeRule(rule)}`).join("\n")
      : null;
  return { field: "Rules", was: lines(before, oldLabels), willBe: lines(after, newLabels) };
}

/** Evaluate each old rule's own pattern with the real policy, including scoped agents. */
export function reviewPolicy(before: PermissionRule[], after: PermissionRule[]): string | null {
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  const sentences = new Set<string>();
  const agents = new Set([
    undefined,
    ...before.map((r) => r.scope.agent),
    ...after.map((r) => r.scope.agent),
  ]);
  const verbs = {
    read: "Reading",
    edit: "Editing",
    execute: "Running",
    fetch: "Fetching",
    other: "Other requests",
  };
  const decisions = { allow: "allowed", deny: "denied", ask: "asked about" };
  for (const rule of before) {
    for (const agent of rule.scope.agent ? [rule.scope.agent] : agents) {
      for (const kind of rule.match.kind ? [rule.match.kind] : ruleKindSchema.options) {
        const path = rule.match.path;
        const command =
          rule.match.command?.filter((word, i, words) => word !== "*" || i !== words.length - 1) ??
          null;
        const request = {
          kind,
          name: command?.join(" ") ?? kind,
          command,
          locations: path ? [{ path, real: null, inside: path }] : [],
        };
        const who = agent ? { name: agent } : null;
        const was = decide(request, before, who);
        const willBe = decide(request, after, who);
        if (was === willBe) continue;
        const pattern = [command?.join(" "), path]
          .filter(Boolean)
          .map((text) => `\`${text}\``)
          .join(" on ");
        sentences.add(
          `${verbs[kind]}${pattern ? ` ${pattern}` : ""}${agent ? ` for ${agent}` : ""}: was ${decisions[was]}, now ${decisions[willBe]}.`,
        );
      }
    }
  }
  return ["Rules are checked top to bottom; the first match decides.", ...sentences].join(" ");
}
