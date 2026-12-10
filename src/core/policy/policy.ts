// Permission rules (docs/ARCHITECTURE.md, section 19): consulted when an engine asks for
// permission, before the user is asked. The first matching rule wins; no match is "ask",
// and the agent's autonomy decides as before.
//
// `decide` is pure. Locations are resolved against the project first (`resolveLocations`),
// because "inside the project" must follow symlinks and "..", which needs the file system.

import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { PermissionRule, RuleDecision, RuleKind } from "@shared/config";
import type { ItemOfKind } from "@shared/contracts";
import type { Db } from "../db/db";
import { getAgent } from "../db/rows";
import { isSameOrInside } from "../platform/paths";
import type { PermissionPolicy } from "../sessions/types";
import {
  allowCommandProblem,
  commandMatchesLoosely,
  commandMatchesStrictly,
  type Platform,
} from "./command";

type ToolKind = ItemOfKind<"tool_call">["toolKind"];

export interface ResolvedLocation {
  /** As the engine gave it. */
  path: string;
  /** With symlinks and ".." resolved; null when that failed (a broken link, no access). */
  real: string | null;
  /** Relative to the project with "/" separators ("" for the project itself); null outside. */
  inside: string | null;
}

export interface PolicyRequest {
  kind: ToolKind;
  /**
   * The tool's real name (Claude Code's `mcp__github__create_issue`), else the title. Rules
   * read this, never the display title, which an engine words as it likes.
   */
  name: string;
  /** Text or argv, as the engine gave it; null when it gave none. */
  command: string | readonly string[] | null;
  locations: readonly ResolvedLocation[];
}

export interface PolicyAgent {
  name: string;
}

/** The rule kind a tool kind counts as: deleting and moving are edits, searching is reading. */
export function ruleKindOf(kind: ToolKind): RuleKind {
  switch (kind) {
    case "read":
    case "search":
      return "read";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "execute":
      return "execute";
    case "fetch":
      return "fetch";
    default:
      return "other";
  }
}

const fold = (name: string) => name.normalize("NFC").toLowerCase();

function allowMatches(
  match: PermissionRule["match"],
  request: PolicyRequest,
  platform: Platform,
): boolean {
  // An allowed request never touches anything outside the project.
  if (request.locations.some((l) => l.inside === null)) return false;
  // A read or search without a location may cover the whole disk (Grep sends none).
  if (ruleKindOf(request.kind) === "read" && request.locations.length === 0) return false;
  if (match.path !== undefined) {
    const glob = new Bun.Glob(match.path);
    if (request.locations.length === 0) return false;
    if (!request.locations.every((l) => l.inside !== null && glob.match(l.inside))) return false;
  }
  if (match.command !== undefined) {
    return (
      request.command !== null && commandMatchesStrictly(match.command, request.command, platform)
    );
  }
  // A command is allowed only by a rule that names it.
  return ruleKindOf(request.kind) !== "execute";
}

/** Every trailing part of a path, lower case: a deny glob is tried against each. */
function pathTails(path: string): string[] {
  const parts = path
    .toLowerCase()
    .split(/[\\/]+/)
    .filter((p) => p !== "");
  return parts.map((_, i) => parts.slice(i).join("/"));
}

function looseMatches(match: PermissionRule["match"], request: PolicyRequest): boolean {
  if (match.path !== undefined) {
    const glob = new Bun.Glob(match.path.toLowerCase());
    const hit = request.locations.some((l) =>
      [l.inside?.toLowerCase(), ...pathTails(l.path), ...(l.real ? pathTails(l.real) : [])].some(
        (candidate) => candidate !== undefined && glob.match(candidate),
      ),
    );
    if (!hit) return false;
  }
  if (
    match.command !== undefined &&
    !commandMatchesLoosely(match.command, request.command, request.name)
  ) {
    return false;
  }
  return true;
}

function ruleMatches(
  rule: PermissionRule,
  request: PolicyRequest,
  agent: PolicyAgent | null,
  platform: Platform,
): boolean {
  const scoped = rule.scope.agent;
  if (scoped !== undefined && (agent === null || fold(agent.name) !== fold(scoped))) return false;
  if (rule.match.kind !== undefined && ruleKindOf(request.kind) !== rule.match.kind) return false;
  return rule.decision === "allow"
    ? allowMatches(rule.match, request, platform)
    : looseMatches(rule.match, request);
}

/** Section 19: the decision of the first rule that matches, or "ask". */
export function decide(
  request: PolicyRequest,
  rules: readonly PermissionRule[],
  agent: PolicyAgent | null,
  platform: Platform = process.platform,
): RuleDecision {
  for (const rule of rules) {
    if (ruleMatches(rule, request, agent, platform)) return rule.decision;
  }
  return "ask";
}

/** Why a rule could never do what it says, or null. The config service refuses such rules. */
export function ruleProblem(rule: PermissionRule): string | null {
  if (rule.decision !== "allow") return null;
  const { kind, command, path } = rule.match;
  if (command !== undefined) return allowCommandProblem(command);
  if (kind === undefined && path === undefined) {
    return "An allow rule must name a kind, a command or a path.";
  }
  if (kind === "execute") return "An allow rule for commands must name the command.";
  return null;
}

// ─── Locations ───────────────────────────────────────────────────────────────────────────

const real = (path: string): string => realpathSync.native(path);

/**
 * Resolves `path` the way the operating system would: each existing part through its
 * symlinks, ".." from the real folder it follows. Parts that do not exist yet are joined as
 * written. Null when a part exists but cannot be resolved (a broken symlink, no access).
 */
function resolveReal(path: string, platform: Platform): string | null {
  const { root } = parse(path);
  const parts = path.slice(root.length).split(platform === "win32" ? /[\\/]+/ : /\/+/);
  let current: string;
  try {
    current = real(root);
  } catch {
    return null;
  }
  let missing = false;
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    if (!missing) {
      try {
        current = real(next);
        continue;
      } catch {
        try {
          lstatSync(next);
          return null; // it exists but does not resolve: never trust where it points
        } catch {
          missing = true;
        }
      }
    }
    current = next;
  }
  return current;
}

/** Windows names that are devices in every folder: `NUL`, `COM1.txt`, … */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;

/**
 * Whether an engine or the platform may read `path` otherwise than `path.resolve` does:
 * surrounding whitespace (engines trim it), a leading `~` (a home folder), and on Windows a
 * UNC or device path, a drive-relative path (`C:file`), a stream (`file:name`) or a device
 * name. Such a path is never inside the project.
 */
export function readsSpecially(path: string, platform: Platform): boolean {
  if (path !== path.trim() || path.startsWith("~")) return true;
  if (platform !== "win32") return false;
  return (
    /^[\\/]{2}/.test(path) ||
    /^[a-z]:(?![\\/])/i.test(path) ||
    path.replace(/^[a-z]:/i, "").includes(":") ||
    path.split(/[\\/]/).some((part) => WINDOWS_DEVICE.test(part.trimEnd()))
  );
}

/**
 * Each location of a request, resolved against the project folder `root`. A location is
 * inside only when both readings put it there: as text (`path.resolve`, the way engines
 * resolve a path, ".." folded first) and through its symlinks (".." after a link goes up
 * from where the link points).
 */
export function resolveLocations(
  root: string,
  paths: readonly string[],
  platform: Platform = process.platform,
): ResolvedLocation[] {
  let realRoot: string | null;
  try {
    realRoot = real(root);
  } catch {
    realRoot = null;
  }
  return paths.map((path) => {
    if (realRoot === null || readsSpecially(path, platform)) {
      return { path, real: null, inside: null };
    }
    // Joined as text: path.join would fold ".." before the symlink in front of it is seen.
    const absolute = isAbsolute(path) ? path : `${realRoot}${sep}${path}`;
    const resolved = resolveReal(absolute, platform);
    if (
      resolved === null ||
      !isSameOrInside(resolve(root, path), root) ||
      !isSameOrInside(resolved, root)
    ) {
      return { path, real: resolved, inside: null };
    }
    const rel = relative(realRoot, resolved);
    return { path, real: resolved, inside: rel.split(sep).join("/") };
  });
}

// ─── The policy the session manager consults ─────────────────────────────────────────────

/**
 * Built in, ahead of the project's rules, for a task with read access: it never edits, and
 * the user decides each command and anything else that is not plainly reading. The task's
 * session runs with autonomy "ask" (task service), so "ask" reaches the user.
 */
export const READ_ONLY_RULES: readonly PermissionRule[] = [
  { scope: {}, match: { kind: "edit" }, decision: "deny" },
  { scope: {}, match: { kind: "execute" }, decision: "ask" },
  { scope: {}, match: { kind: "other" }, decision: "ask" },
];

export function createPermissionPolicy(deps: {
  db: Db;
  /** The project's rules, in order. */
  rulesFor(projectId: string): readonly PermissionRule[];
  platform?: Platform;
}): PermissionPolicy {
  const { db } = deps;
  return {
    decide({ sessionId, taskId, agentId, request }) {
      if (taskId === null) return "ask";
      const task = db
        .query<{ project_id: string; access: string }, [string]>(
          "SELECT project_id, access FROM tasks WHERE id = ?1",
        )
        .get(taskId);
      if (!task) return "ask";
      const rules = [
        ...(task.access === "read" ? READ_ONLY_RULES : []),
        ...deps.rulesFor(task.project_id),
      ];
      if (rules.length === 0) return "ask";
      const cwd = db
        .query<{ cwd: string }, [string]>("SELECT cwd FROM sessions WHERE id = ?1")
        .get(sessionId)?.cwd;
      if (cwd === undefined) return "ask";
      const agent = agentId ? getAgent(db, agentId) : null;
      return decide(
        { ...request, locations: resolveLocations(cwd, request.paths, deps.platform) },
        rules,
        agent ? { name: agent.name } : null,
        deps.platform,
      );
    },
  };
}
