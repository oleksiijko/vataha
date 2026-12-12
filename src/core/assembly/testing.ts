import { rmSync } from "node:fs";
import type { Project } from "@shared/contracts";
import { newId } from "@shared/ids";
import { createBus } from "../bus";
import { defaultSettings } from "../config/project-file";
import { openDatabase } from "../db/db";
import {
  agentToRow,
  assemblyRecordToRow,
  getTask,
  getTaskSession,
  insertRow,
  pageLandings,
  partRecordToRow,
  projectToRow,
} from "../db/rows";
import { createEngineRegistry, fakeEngine } from "../engines/registry";
import { createRoomService } from "../rooms/rooms";
import { createFakeSessions } from "../tasks/fake-sessions";
import { createTaskService } from "../tasks/tasks";
import { makeTempDir } from "../testing";
import { makeRepo } from "../workspaces/test-repo";
import { detachAt } from "./git";
import { createAssemblyService } from "./service";

export const cleanups: Array<() => Promise<void>> = [];

/** Real-git landings spawn many processes; Windows CI needs more than Bun's default. */
export function assemblyTestTimeout(timeoutMs = 5_000): number {
  return process.platform === "win32" ? Math.max(timeoutMs, 30_000) : timeoutMs;
}

export async function harness(
  checkCommand: string | null = null,
  copyFiles: string[] = [],
  initialFiles: Record<string, string> = {},
) {
  const dataDir = makeTempDir();
  const repo = await makeRepo({
    "api.ts": "export const routes = ['/health'];\n",
    ...initialFiles,
  });
  const db = openDatabase(dataDir);
  const bus = createBus();
  const sessions = createFakeSessions(db, bus);
  const engines = createEngineRegistry({ db, bus, builtins: [fakeEngine()] });
  const now = Date.now();
  const project = {
    id: newId(),
    name: "app",
    path: repo,
    setupCommand: null,
    checkCommand,
    createdAt: now,
  };
  const agent = {
    id: newId(),
    revision: 0,
    name: "Builder",
    engineId: "fake",
    model: null,
    engineMode: null,
    autonomy: "free" as const,
    instructions: "",
    skills: [],
    color: "blue" as const,
    createdAt: now,
    updatedAt: now,
  };
  insertRow(db, "projects", projectToRow(project));
  insertRow(db, "agents", agentToRow(agent));
  const settingsFor = (p: Project) => ({ ...defaultSettings(p), copyFiles });
  const tasks = createTaskService({ db, bus, sessions, dataDir, settingsFor });
  const rooms = createRoomService({ db, bus, sessions, tasks });
  let service = createAssemblyService({ db, bus, tasks, rooms, dataDir, engines, settingsFor });
  tasks.attachAssembly(service);
  const room = rooms.create("Integration");
  const card = await tasks.create({
    projectId: project.id,
    prompt: "A feature",
    kind: "assembly",
    baseRef: "main",
    roomId: room.id,
  });
  await tasks.ensureWorkspace(card.id);
  const saved = getTask(db, card.id);
  if (!saved?.worktreePath || !saved.baseSha) throw new Error("Missing assembly workspace");
  const initialTip = saved.baseSha;
  await detachAt(saved.worktreePath, saved.baseSha);
  insertRow(
    db,
    "assemblies",
    assemblyRecordToRow({
      revision: 0,
      taskId: card.id,
      verifiedTip: saved.baseSha,
      contract: "Keep both routes",
      contractUpdatedAt: now,
      paused: false,
      checksMode: "combined",
      tipCheck: { status: "passed", sha: saved.baseSha, summary: null, at: now },
      removedParts: {},
      updatedAt: now,
    }),
  );
  async function newPart(title: string, dependsOn: string[] = []) {
    const task = await tasks.create({
      projectId: project.id,
      agentId: agent.id,
      title,
      prompt: title,
      parentTaskId: card.id,
      ownWorktreeFrom: initialTip,
    });
    insertRow(
      db,
      "assembly_parts",
      partRecordToRow({
        taskId: task.id,
        dependsOn,
        landedSha: null,
        lastSyncedTip: initialTip,
        checkOutputs: [],
        excluded: false,
        attempts: 0,
        pendingCommits: 0,
        commitAsked: false,
        merging: null,
        approvedMerges: [],
        nextPromptLines: [],
        contractSeenAt: null,
      }),
    );
    rooms.addMember(room.id, task.id);
    return task;
  }
  async function part(title: string) {
    const task = await newPart(title);
    await tasks.start(task.id);
    const started = getTask(db, task.id);
    const session = getTaskSession(db, task.id);
    if (!started?.worktreePath || !session) throw new Error("Part did not start");
    sessions.finish(session.id, "cancelled");
    return { ...started, worktreePath: started.worktreePath, sessionId: session.id };
  }
  cleanups.push(async () => {
    await service.dispose();
    rooms.dispose();
    await tasks.dispose();
    await sessions.stopAll();
    await engines.dispose();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  return {
    db,
    bus,
    tasks,
    sessions,
    get service() {
      return service;
    },
    async restart() {
      await service.dispose();
      service = createAssemblyService({ db, bus, tasks, rooms, dataDir, engines, settingsFor });
      tasks.attachAssembly(service);
      await service.recover();
      await service.idle();
    },
    dataDir,
    project,
    rooms,
    repo,
    card: saved,
    part,
    newPart,
    consent: () => ({
      expectedRevision: service.get(card.id).revision,
      expectedTip: service.get(card.id).verifiedTip,
    }),
    log: () => pageLandings(db, card.id, { limit: 100 }).landings,
    async land(id: string) {
      await service.land(card.id, id, {
        expectedRevision: service.get(card.id).revision,
        expectedTip: service.get(card.id).verifiedTip,
      });
      await service.idle();
    },
  };
}
