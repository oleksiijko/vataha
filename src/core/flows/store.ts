// Saved flows (docs/ARCHITECTURE.md, section 10): the graphs the canvas and the setup chat
// build. Running one freezes its graph in the run, so editing a flow never changes a run.

import type { Flow, FlowGraph, FlowPatch } from "@shared/contracts";
import { graphProblems } from "@shared/flow-graph";
import { newId } from "@shared/ids";
import { NAME_MAX } from "@shared/limits";
import { nameIdentity } from "@shared/names";
import { expandSubflows } from "@shared/subflows";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { flowToRow, getFlow, getFlowRun, insertRow, listFlows } from "../db/rows";
import { HttpError } from "../http/server";

export interface FlowStore {
  list(): Flow[];
  /** Throws 404. */
  get(flowId: string): Flow;
  /** Checks the graph's structure (400 with every problem) and the name (409 when taken). */
  createFlow(graph: FlowGraph, name: string): Flow;
  /**
   * `createFlow` without the event: an import calls it inside its transaction and announces
   * the flows after the commit (config's `FlowBundleStore`).
   */
  insert(input: { name: string; graph: FlowGraph }): Flow;
  update(flowId: string, patch: FlowPatch): Flow;
  remove(flowId: string, expectedRevision: number): void;
}

function checkName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "" || trimmed.length > NAME_MAX) {
    throw new HttpError(400, `A flow needs a name of at most ${NAME_MAX} characters.`);
  }
  return trimmed;
}

function checkGraph(graph: FlowGraph): FlowGraph {
  const problems = graphProblems(graph);
  if (problems.length > 0) throw new HttpError(400, problems.join(" "), { problems });
  return graph;
}

const isNameClash = (error: unknown) =>
  error instanceof Error && /UNIQUE constraint failed: flows\.name/.test(error.message);

export function createFlowStore(deps: { db: Db; bus: Bus }): FlowStore {
  const { db, bus } = deps;

  const get = (flowId: string): Flow => {
    const flow = getFlow(db, flowId);
    if (!flow) throw new HttpError(404, "There is no such flow. It may have been deleted.");
    return flow;
  };

  function save(flow: Flow, insert: boolean, announce = true): Flow {
    if (
      listFlows(db).some(
        (entry) => entry.id !== flow.id && nameIdentity(entry.name) === nameIdentity(flow.name),
      )
    )
      throw new HttpError(409, `A flow named "${flow.name}" already exists.`);
    try {
      expandSubflows(flow.id, flow.graph, (id) =>
        id === flow.id ? flow.graph : getFlow(db, id)?.graph,
      );
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const row = flowToRow(flow);
    try {
      if (insert) insertRow(db, "flows", row);
      else {
        db.query(
          "UPDATE flows SET name = ?2, graph = ?3, updated_at = ?4, revision = ?5 WHERE id = ?1",
        ).run(row.id, row.name, row.graph, row.updated_at, row.revision);
      }
    } catch (error) {
      if (isNameClash(error))
        throw new HttpError(409, `A flow named "${flow.name}" already exists.`);
      throw error;
    }
    const saved = get(flow.id);
    if (announce) bus.emit("flow.updated", { flow: saved });
    return saved;
  }

  function create(graph: FlowGraph, name: string, announce: boolean): Flow {
    const now = Date.now();
    return save(
      {
        id: newId(),
        revision: 1,
        name: checkName(name),
        graph: checkGraph(graph),
        createdAt: now,
        updatedAt: now,
      },
      true,
      announce,
    );
  }

  return {
    list: () => listFlows(db),
    get,
    createFlow: (graph, name) => create(graph, name, true),
    insert: ({ name, graph }) => create(graph, name, false),
    update(flowId, patch) {
      const saved = transaction(db, () => {
        const flow = get(flowId);
        requireRevision(flow.revision, patch.expectedRevision);
        return save(
          {
            ...flow,
            revision: flow.revision + 1,
            name: patch.name === undefined ? flow.name : checkName(patch.name),
            graph: patch.graph === undefined ? flow.graph : checkGraph(patch.graph),
            updatedAt: Date.now(),
          },
          false,
          false,
        );
      });
      bus.emit("flow.updated", { flow: saved });
      return saved;
    },
    remove(flowId, expectedRevision) {
      const runs = transaction(db, () => {
        const flow = get(flowId);
        requireRevision(flow.revision, expectedRevision);
        const runs = db
          .query<{ id: string }, [string]>("SELECT id FROM flow_runs WHERE flow_id = ?1")
          .all(flowId);
        // Runs keep their snapshot; the FK and migration 085 also bump their revisions.
        db.query("DELETE FROM flows WHERE id = ?1").run(flowId);
        return runs;
      });
      bus.emit("flow.removed", { flowId });
      for (const { id } of runs) {
        const run = getFlowRun(db, id);
        if (run) bus.emit("flow_run.updated", { run });
      }
    },
  };
}
