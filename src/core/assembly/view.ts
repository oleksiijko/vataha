// The assembly as the UI and the routes see it (section 22): its own row, its card's task, and
// each part with the state derived from its task, its newest landing and its dependencies.

import type { Assembly, AssemblyPart, Landing, PartState, Task } from "@shared/contracts";
import type { Db } from "../db/db";
import {
  type AssemblyRecord,
  getAssemblyRecord,
  getTask,
  lastLandingByPart,
  listAssemblyRecords,
  listOverlaps,
  listPartRecords,
  type PartRecord,
} from "../db/rows";

/** Every assembly whose card is not archived, as `/api/state` lists them. */
export function listAssemblies(db: Db): Assembly[] {
  return listAssemblyRecords(db).map((record) => buildAssembly(db, record));
}

export function getAssembly(db: Db, taskId: string): Assembly | null {
  const record = getAssemblyRecord(db, taskId);
  return record ? buildAssembly(db, record) : null;
}

function buildAssembly(db: Db, record: AssemblyRecord): Assembly {
  const card = getTask(db, record.taskId);
  // The card, its branch and its folder are written in the transaction that adds the row.
  if (!card || card.branch === null || card.worktreePath === null || card.baseRef === null) {
    throw new Error(`Assembly ${record.taskId} has no card with an integration branch and folder`);
  }
  const records = listPartRecords(db, record.taskId);
  const tasks = new Map<string, Task>();
  for (const part of records) {
    const task = getTask(db, part.taskId);
    if (task) tasks.set(task.id, task);
  }
  const byId = new Map(records.map((part) => [part.taskId, part]));
  const landings = lastLandingByPart(db, record.taskId);
  const parts = records.flatMap((part) => {
    const task = tasks.get(part.taskId);
    if (!task) return [];
    const deps = dependencyStanding(part, { byId, tasks, removed: record.removedParts });
    return [
      {
        taskId: part.taskId,
        dependsOn: part.dependsOn,
        state: partState({
          part,
          task,
          lastLanding: landings.get(part.taskId) ?? null,
          waitingFor: deps.waitingFor,
          removed: deps.removed.length,
        }),
        waitingFor: deps.waitingFor,
        removedDependencies: deps.removed,
        landedSha: part.landedSha,
        lastSyncedTip: part.lastSyncedTip,
        pendingCommits: part.pendingCommits,
        attempts: part.attempts,
        excluded: part.excluded,
        checkOutputs: part.checkOutputs,
        lastLanding: landings.get(part.taskId) ?? null,
      } satisfies AssemblyPart,
    ];
  });
  return {
    taskId: record.taskId,
    revision: record.revision,
    integrationBranch: card.branch,
    baseBranch: card.baseRef,
    verifiedTip: record.verifiedTip,
    folder: card.worktreePath,
    contract: record.contract,
    paused: record.paused,
    checksMode: record.checksMode,
    tipCheck: record.tipCheck,
    parts,
    overlaps: listOverlaps(db, record.taskId),
    updatedAt: record.updatedAt,
  };
}

/**
 * Splits a part's dependencies into those removed (deleted, archived or excluded), named for
 * "Blocked: … was removed", and those that have not landed yet ("Waiting for …").
 */
export function dependencyStanding(
  part: PartRecord,
  family: {
    byId: ReadonlyMap<string, PartRecord>;
    tasks: ReadonlyMap<string, Task>;
    removed: Readonly<Record<string, string>>;
  },
): { waitingFor: string[]; removed: Array<{ taskId: string; title: string }> } {
  const waitingFor: string[] = [];
  const removed: Array<{ taskId: string; title: string }> = [];
  for (const id of part.dependsOn) {
    const dep = family.byId.get(id);
    const task = family.tasks.get(id);
    if (!dep || !task) {
      removed.push({ taskId: id, title: family.removed[id] ?? "A removed part" });
    } else if (dep.excluded || task.archivedAt !== null) {
      removed.push({ taskId: id, title: task.title });
    } else if (dep.landedSha === null) {
      waitingFor.push(id);
    }
  }
  return { waitingFor, removed };
}

/** The precedence of `partStateSchema` in contracts.ts. */
export function partState(input: {
  part: Pick<PartRecord, "excluded" | "landedSha" | "pendingCommits">;
  task: Pick<Task, "status" | "attention">;
  lastLanding: Pick<Landing, "status"> | null;
  waitingFor: readonly string[];
  removed: number;
}): PartState {
  const { part, task, lastLanding } = input;
  if (part.excluded) return "excluded";
  if (lastLanding?.status === "running") return "landing";
  if (lastLanding?.status === "queued") return "queued";
  if (task.status === "needs_you" && task.attention?.kind === "landing") return "held";
  if (task.status === "todo") {
    if (input.removed > 0) return "blocked";
    return input.waitingFor.length > 0 ? "waiting" : "todo";
  }
  if (lastLanding?.status === "conflict") return "conflict";
  if (lastLanding?.status === "checks_failed") return "checks_failed";
  if (task.status === "working") return "working";
  return part.pendingCommits === 0 && part.landedSha !== null ? "landed" : "unlanded";
}
