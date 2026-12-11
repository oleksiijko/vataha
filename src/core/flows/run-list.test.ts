import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { flowRunListSchema, flowRunSchema, flowSchema, projectSchema } from "@shared/contracts";
import { makeTempDir, startTestCore } from "../testing";

test("run history is filtered, paged and retained when a flow is deleted", async () => {
  const core = await startTestCore();
  const dir = makeTempDir("vataha-run-list-");
  const post = async (path: string, body: unknown) => {
    const response = await core.api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    return response.json();
  };
  try {
    const project = projectSchema.parse(await post("/api/projects", { path: dir }));
    const graph = {
      blocks: [
        { id: "gate", name: "Approval", type: "gate", prompt: "Approve", position: { x: 0, y: 0 } },
      ],
      edges: [],
      startBlockId: "gate",
      maxSteps: 20,
    };
    const flow = flowSchema.parse(await post("/api/flows", { name: "Approval", graph }));
    const other = flowSchema.parse(await post("/api/flows", { name: "Other", graph }));
    const first = flowRunSchema.parse(
      await post(`/api/flows/${flow.id}/run`, { projectId: project.id, goal: "First" }),
    );
    const second = flowRunSchema.parse(
      await post(`/api/flows/${flow.id}/run`, { projectId: project.id, goal: "Second" }),
    );
    await post(`/api/flows/${other.id}/run`, { projectId: project.id, goal: "Other" });
    const forTask = flowRunListSchema.parse(
      await (await core.api(`/api/flow-runs?taskId=${first.taskId}`)).json(),
    );
    expect(forTask.runs.map((run) => run.id)).toEqual([first.id]);
    expect(forTask.before).toBeNull();
    const newest = flowRunListSchema.parse(
      await (await core.api(`/api/flow-runs?flowId=${flow.id}&limit=1`)).json(),
    );
    expect(newest.runs.map((run) => run.id)).toEqual([second.id]);
    expect(newest.before).toBe(second.id);
    const older = flowRunListSchema.parse(
      await (
        await core.api(`/api/flow-runs?flowId=${flow.id}&limit=1&before=${newest.before}`)
      ).json(),
    );
    expect(older.runs.map((run) => run.id)).toEqual([first.id]);
    expect(older.before).toBeNull();
    expect((await core.api(`/api/flow-runs?flowId=${other.id}&before=${first.id}`)).status).toBe(
      400,
    );
    expect((await core.api("/api/flow-runs?limit=100000")).status).toBe(400);
    const beforeDelete = flowRunListSchema.parse(await (await core.api("/api/flow-runs")).json());
    expect(
      (
        await core.api(`/api/flows/${flow.id}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: flow.revision }),
        })
      ).status,
    ).toBe(204);
    const all = flowRunListSchema.parse(await (await core.api("/api/flow-runs")).json());
    expect(all.runs.find((run) => run.id === first.id)?.flowId).toBeNull();
    const retained = all.runs.find((run) => run.id === first.id);
    const prior = beforeDelete.runs.find((run) => run.id === first.id);
    expect(retained?.revision).toBe((prior?.revision ?? 0) + 1);
  } finally {
    await core.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
