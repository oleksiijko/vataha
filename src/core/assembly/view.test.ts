import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { Landing, Task } from "@shared/contracts";
import { newId } from "@shared/ids";
import { type Db, openDatabase } from "../db/db";
import {
  type AssemblyRecord,
  agentToRow,
  assemblyRecordToRow,
  insertRow,
  landingToRow,
  type PartRecord,
  pageLandings,
  partRecordToRow,
  projectToRow,
  taskToRow,
} from "../db/rows";
import { makeTempDir } from "../testing";
import { getAssembly, listAssemblies, partState } from "./view";

const T = 1_760_000_000_000;
const projectId = newId();
const agentId = newId();

let dataDir: string;
let db: Db;
beforeAll(() => {
  dataDir = makeTempDir();
  db = openDatabase(dataDir);
  insertRow(
    db,
    "projects",
    projectToRow({
      id: projectId,
      name: "Shop",
      path: "/work/shop",
      setupCommand: null,
      checkCommand: "bun test",
      createdAt: T,
    }),
  );
  insertRow(
    db,
    "agents",
    agentToRow({
      id: agentId,
      name: "Builder",
      engineId: "fake",
      model: null,
      engineMode: null,
      autonomy: "free",
      instructions: "",
      color: "teal",
      createdAt: T,
      updatedAt: T,
    }),
  );
});
afterAll(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function task(over: Partial<Task>): Task {
  return {
    id: newId(),
    kind: "single",
    parentTaskId: null,
    projectId,
    agentId,
    title: "Part",
    prompt: "Do the part",
    status: "todo",
    attention: null,
    activity: null,
    checks: null,
    git: null,
    pullRequest: null,
    position: 1,
    isolation: "worktree",
    baseRef: null,
    baseSha: null,
    branch: null,
    worktreePath: null,
    roomId: null,
    flowBlockId: null,
    usage: null,
    createdAt: T,
    updatedAt: T,
    archivedAt: null,
    ...over,
  };
}

function part(taskId: string, over: Partial<PartRecord> = {}): PartRecord {
  return {
    taskId,
    dependsOn: [],
    landedSha: null,
    lastSyncedTip: null,
    checkOutputs: [],
    excluded: false,
    attempts: 0,
    pendingCommits: 0,
    commitAsked: false,
    merging: null,
    approvedMerges: [],
    nextPromptLines: [],
    contractSeenAt: null,
    ...over,
  };
}

function landing(over: Partial<Omit<Landing, "id">>): Omit<Landing, "id"> {
  return {
    assemblyId: "",
    revision: 1,
    refusalReason: null,
    droppedLinesTruncated: false,
    droppedLinesOmitted: 0,
    kind: "part",
    partId: null,
    partTitle: "",
    status: "landed",
    counted: false,
    tipBefore: null,
    tipAfter: null,
    partHead: null,
    files: [],
    conflictFiles: [],
    droppedLines: [],
    checkTail: null,
    detail: null,
    createdAt: T,
    startedAt: null,
    endedAt: null,
    ...over,
  };
}

function addAssembly(card: Task, over: Partial<AssemblyRecord> = {}): AssemblyRecord {
  insertRow(db, "tasks", taskToRow(card));
  const record: AssemblyRecord = {
    revision: 1,
    taskId: card.id,
    verifiedTip: "b".repeat(40),
    contract: "Errors are { error: string }.",
    contractUpdatedAt: T,
    paused: false,
    checksMode: "combined",
    tipCheck: { status: "passed", sha: "b".repeat(40), summary: null, at: T },
    removedParts: {},
    updatedAt: T,
    ...over,
  };
  insertRow(db, "assemblies", assemblyRecordToRow(record));
  return record;
}

function addPart(cardId: string, over: Partial<Task>, record: Partial<PartRecord> = {}): Task {
  const t = task({ parentTaskId: cardId, ...over });
  insertRow(db, "tasks", taskToRow(t));
  insertRow(db, "assembly_parts", partRecordToRow(part(t.id, record)));
  return t;
}

function card(over: Partial<Task> = {}): Task {
  return task({
    kind: "assembly",
    title: "Checkout rewrite",
    status: "working",
    baseRef: "main",
    baseSha: "a".repeat(40),
    branch: "vataha/abcd-checkout-rewrite",
    worktreePath: "/data/integration/x",
    ...over,
  });
}

describe("listAssemblies", () => {
  test("joins the card, its parts in creation order, their states and overlaps", () => {
    const c = card();
    addAssembly(c, { removedParts: { [newId()]: "Old part" } });
    const api = addPart(
      c.id,
      { title: "API", status: "review", createdAt: T + 1 },
      {
        landedSha: "c".repeat(40),
      },
    );
    const gone = newId();
    const ui = addPart(c.id, { title: "UI", createdAt: T + 2 }, { dependsOn: [api.id] });
    const docs = addPart(c.id, { title: "Docs", createdAt: T + 3 }, { dependsOn: [gone] });
    insertRow(
      db,
      "landings",
      landingToRow(landing({ assemblyId: c.id, partId: api.id, partTitle: "API" })),
    );
    const [partA = "", partB = ""] = [api.id, ui.id].sort();
    insertRow(db, "assembly_overlaps", {
      assembly_id: c.id,
      part_a: partA,
      part_b: partB,
      path: "src/cart.ts",
      created_at: T,
    });

    const assembly = getAssembly(db, c.id);
    expect(assembly).toMatchObject({
      taskId: c.id,
      integrationBranch: "vataha/abcd-checkout-rewrite",
      baseBranch: "main",
      folder: "/data/integration/x",
      checksMode: "combined",
    });
    expect(assembly?.parts.map((p) => [p.taskId, p.state])).toEqual([
      [api.id, "landed"],
      [ui.id, "todo"],
      [docs.id, "blocked"],
    ]);
    expect(assembly?.parts[0]?.lastLanding?.status).toBe("landed");
    expect(assembly?.parts[2]?.removedDependencies).toEqual([
      { taskId: gone, title: "A removed part" },
    ]);
    expect(assembly?.overlaps).toHaveLength(1);
    expect(listAssemblies(db).map((a) => a.taskId)).toEqual([c.id]);
  });

  test("review metadata round-trips through the stored assembly and landing", () => {
    const c = card();
    addAssembly(c, { revision: 12 });
    const p = addPart(c.id, {
      status: "needs_you",
      attention: { kind: "landing", detail: "Review the resolution." },
    });
    insertRow(
      db,
      "landings",
      landingToRow(
        landing({
          assemblyId: c.id,
          partId: p.id,
          revision: 7,
          status: "held_resolution",
          refusalReason: "rewritten_history",
          droppedLinesTruncated: true,
          droppedLinesOmitted: 37,
        }),
      ),
    );
    expect(getAssembly(db, c.id)).toMatchObject({
      revision: 12,
      parts: [
        {
          lastLanding: {
            revision: 7,
            refusalReason: "rewritten_history",
            droppedLinesTruncated: true,
            droppedLinesOmitted: 37,
          },
        },
      ],
    });
    expect(pageLandings(db, c.id, { limit: 10 }).landings[0]).toMatchObject({
      revision: 7,
      droppedLinesOmitted: 37,
    });
  });

  test("a part waits for a dependency that has not landed; an archived card is not listed", () => {
    const c = card({ archivedAt: T });
    addAssembly(c);
    const first = addPart(c.id, { createdAt: T + 1 });
    addPart(c.id, { createdAt: T + 2 }, { dependsOn: [first.id] });
    expect(getAssembly(db, c.id)?.parts[1]).toMatchObject({
      state: "waiting",
      waitingFor: [first.id],
    });
    expect(listAssemblies(db).some((a) => a.taskId === c.id)).toBe(false);
  });

  test("a deleted part leaves its landings with its title and no id", () => {
    const c = card();
    addAssembly(c);
    const p = addPart(c.id, { title: "Search" });
    insertRow(
      db,
      "landings",
      landingToRow(landing({ assemblyId: c.id, partId: p.id, partTitle: "Search" })),
    );
    db.run("DELETE FROM tasks WHERE id = ?1", [p.id]);
    const page = pageLandings(db, c.id, { limit: 10 });
    expect(page.landings.map((l) => [l.partId, l.partTitle])).toEqual([[null, "Search"]]);
    expect(getAssembly(db, c.id)?.parts).toEqual([]);
  });
});

describe("pageLandings", () => {
  test("pages backwards from the newest landing", () => {
    const c = card();
    addAssembly(c);
    const [a, b, c3] = [1, 2, 3].map((n) =>
      insertRow(db, "landings", landingToRow(landing({ assemblyId: c.id, createdAt: T + n }))),
    );
    const first = pageLandings(db, c.id, { limit: 2 });
    expect(first.landings.map((l) => l.id)).toEqual([c3 ?? 0, b ?? 0]);
    expect(first.hasMore).toBe(true);
    const rest = pageLandings(db, c.id, { before: b ?? 0, limit: 2 });
    expect(rest.landings.map((l) => l.id)).toEqual([a ?? 0]);
    expect(rest.hasMore).toBe(false);
  });
});

describe("partState", () => {
  const base = {
    part: { excluded: false, landedSha: null, pendingCommits: 0 },
    task: { status: "working" as const, attention: null },
    lastLanding: null,
    waitingFor: [],
    removed: 0,
  };

  test("follows the documented precedence", () => {
    expect(partState({ ...base, part: { ...base.part, excluded: true } })).toBe("excluded");
    expect(partState({ ...base, lastLanding: { status: "running" } })).toBe("landing");
    expect(partState({ ...base, lastLanding: { status: "queued" } })).toBe("queued");
    expect(
      partState({
        ...base,
        task: { status: "needs_you", attention: { kind: "landing", detail: "Held" } },
        lastLanding: { status: "held_resolution" },
      }),
    ).toBe("held");
    expect(partState({ ...base, task: { status: "todo", attention: null }, removed: 1 })).toBe(
      "blocked",
    );
    expect(
      partState({ ...base, task: { status: "todo", attention: null }, waitingFor: ["x"] }),
    ).toBe("waiting");
    expect(partState({ ...base, lastLanding: { status: "conflict" } })).toBe("conflict");
    expect(partState({ ...base, lastLanding: { status: "checks_failed" } })).toBe("checks_failed");
    expect(partState(base)).toBe("working");
    expect(
      partState({
        ...base,
        task: { status: "review", attention: null },
        part: { ...base.part, landedSha: "c", pendingCommits: 0 },
      }),
    ).toBe("landed");
    expect(
      partState({
        ...base,
        task: { status: "review", attention: null },
        part: { ...base.part, landedSha: "c", pendingCommits: 2 },
      }),
    ).toBe("unlanded");
  });
});
