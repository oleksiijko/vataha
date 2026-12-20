import { join } from "node:path";
import { type Agent, type Assembly, type NewAssembly, newAssemblySchema } from "@shared/contracts";
import { transaction } from "../db/db";
import {
  assemblyRecordToRow,
  getAgent,
  getProject,
  getTask,
  insertRow,
  partRecordToRow,
} from "../db/rows";
import { HttpError } from "../http/server";
import { branchName } from "../tasks/text";
import { repoOf } from "../workspaces/git";
import { currentBranch, isLocalBranch } from "./git";
import type { AssemblyDeps } from "./service";

export function assertWritablePartAgent(agent: Agent, engines: AssemblyDeps["engines"]): void {
  const engine = engines.get(agent.engineId);
  if (!engine)
    throw new HttpError(409, `The engine for ${agent.name} is unavailable. Choose another agent.`);
  if (agent.autonomy === "workspace")
    throw new HttpError(
      409,
      `${agent.name} leaves changes for review. Assembly needs an agent that can commit in a worktree.`,
    );
  if (engine.driver === "exec" && agent.autonomy === "ask")
    throw new HttpError(
      409,
      `${agent.name} runs read-only with a command-line engine in Ask first. Choose the agent protocol or a mode that can write.`,
    );
}

/** Build the family first; initialization owns setup and the base check before any start. */
export async function createAssembly(
  input: NewAssembly,
  deps: AssemblyDeps,
  initialize: (id: string) => Promise<Assembly>,
): Promise<Assembly> {
  const parsed = newAssemblySchema.safeParse(input);
  if (!parsed.success)
    throw new HttpError(400, parsed.error.issues.map((issue) => issue.message).join(". "));
  const spec = parsed.data;
  const { db, tasks, rooms, engines } = deps;
  const source = getTask(db, spec.sourceTaskId);
  if (!source) throw new HttpError(404, "The source task no longer exists.");
  const project = getProject(db, source.projectId);
  if (!project) throw new HttpError(404, "The project no longer exists.");
  const repo = await repoOf(project.path);
  if (!repo)
    throw new HttpError(409, "Integration needs a git repository with a local base branch.");
  const baseBranch = spec.baseBranch ?? (await currentBranch(repo.root));
  if (!baseBranch || baseBranch === "HEAD" || !(await isLocalBranch(repo.root, baseBranch)))
    throw new HttpError(
      409,
      "Choose a local base branch. HEAD, detached HEADs, tags and remote branches cannot be an integration base.",
    );
  const agents = spec.parts.map((part) => {
    const id = part.agentId ?? source.agentId;
    const agent = id ? getAgent(db, id) : null;
    if (!agent) throw new HttpError(409, `Choose an agent for ${part.title ?? part.ref}.`);
    assertWritablePartAgent(agent, engines);
    return agent;
  });
  const room = rooms.create(source.title);
  let cardId: string | null = null;
  try {
    const card = await tasks.create({
      projectId: project.id,
      title: source.title,
      prompt: source.prompt,
      kind: "assembly",
      isolation: "worktree",
      baseRef: baseBranch,
      roomId: room.id,
    });
    cardId = card.id;
    if (!card.baseSha) throw new Error("The local base has no commit.");
    tasks.setByAssembly(card.id, {
      branch: branchName(card.title, card.id, "vataha/{id}-{slug}"),
      worktreePath: join(deps.dataDir, "worktrees", card.id),
    });
    const now = Date.now();
    insertRow(db, "assemblies", {
      ...assemblyRecordToRow({
        revision: 0,
        taskId: card.id,
        verifiedTip: card.baseSha,
        contract: spec.contract,
        contractUpdatedAt: now,
        paused: false,
        checksMode: "combined",
        tipCheck: { status: "running", sha: card.baseSha, summary: null, at: now },
        removedParts: {},
        updatedAt: now,
      }),
      start_requested: spec.start ? 1 : 0,
    });
    const ids = new Map<string, string>();
    for (const [index, part] of spec.parts.entries()) {
      const agent = agents[index];
      if (!agent) throw new Error("A validated part lost its agent.");
      const child = await tasks.create({
        projectId: project.id,
        agentId: agent.id,
        title: part.title,
        prompt: part.prompt,
        parentTaskId: card.id,
        ownWorktreeFrom: card.baseSha,
      });
      ids.set(part.ref, child.id);
    }
    transaction(db, () => {
      for (const part of spec.parts) {
        const id = ids.get(part.ref);
        if (!id) throw new Error("A validated part was not created.");
        insertRow(
          db,
          "assembly_parts",
          partRecordToRow({
            taskId: id,
            dependsOn: part.dependsOn.map((ref) => {
              const dependency = ids.get(ref);
              if (!dependency) throw new Error("A validated dependency was not created.");
              return dependency;
            }),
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
          }),
        );
        rooms.addMember(room.id, id);
      }
    });
    return await initialize(card.id);
  } catch (error) {
    // No agent has started when construction fails. Remove only the family we made.
    if (cardId && getTask(db, cardId)) await tasks.remove(cardId, { force: true });
    else {
      db.query("DELETE FROM rooms WHERE id=?1").run(room.id);
      deps.bus.emit("room.removed", { roomId: room.id });
    }
    throw error;
  }
}
