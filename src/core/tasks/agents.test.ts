import { expect, spyOn, test } from "bun:test";
import type { Agent } from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { apiOf } from "../config/test-api";
import { getAgent } from "../db/rows";
import { fakeEngine, fakeExecEngine } from "../engines/registry";
import { startTestCore } from "../testing";

test("Edit workspace is restricted to Codex CLI on create and update", async () => {
  const core = await startTestCore({}, { engines: [fakeEngine(), fakeExecEngine("codex")] });
  const api = apiOf(core);
  try {
    const fields = { name: "Builder", autonomy: "workspace" };
    expect(
      await api.refused("POST", "/api/agents", { ...fields, engineId: "fake" }, 400),
    ).toContain("Codex");
    const agent = await api.post<Agent>("/api/agents", { ...fields, engineId: "fake-codex" }, 201);
    expect(agent.autonomy).toBe("workspace");
    const path = `/api/agents/${agent.id}`;
    expect(await api.refused("PATCH", path, { engineId: "fake" }, 400)).toContain("Codex");
    expect((await api.patch<Agent>(path, { engineId: "fake", autonomy: "ask" })).autonomy).toBe(
      "ask",
    );
  } finally {
    await core.dispose();
  }
});

test("agent revisions bind every write, including same-time edits and deletion", async () => {
  const core = await startTestCore();
  const api = apiOf(core);
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    const opened = await api.post<Agent>("/api/agents", { name: "Consent", engineId: "fake" }, 201);
    expect(opened.revision).toBe(0);
    const missing = await core.api(`/api/agents/${opened.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ autonomy: "free" }),
    });
    expect(missing.status).toBe(400);
    let current = opened;
    for (const fields of [
      { autonomy: "free" },
      { autonomy: "ask" },
      { name: "Renamed" },
      { instructions: "Read carefully" },
      { model: "fake-small" },
      { engineMode: "default" },
      { color: "teal" },
      { engineId: "fake" },
    ]) {
      const next = await api.patch<Agent>(`/api/agents/${opened.id}`, {
        ...fields,
        expectedRevision: current.revision,
      });
      expect(next.revision).toBe(current.revision + 1);
      expect(next.updatedAt).toBe(opened.updatedAt);
      current = next;
    }
    expect(
      await api.refused(
        "PATCH",
        `/api/agents/${opened.id}`,
        { autonomy: "free", expectedRevision: opened.revision },
        409,
      ),
    ).toBe(REVISION_CONFLICT);
    expect(
      await api.refused(
        "DELETE",
        `/api/agents/${opened.id}`,
        { expectedRevision: opened.revision },
        409,
      ),
    ).toBe(REVISION_CONFLICT);
    expect(getAgent(core.db, opened.id)).toEqual(current);
    core.db.query("UPDATE agents SET instructions = 'Internal write' WHERE id = ?1").run(opened.id);
    expect(getAgent(core.db, opened.id)?.revision).toBe(current.revision + 1);
    await api.request(
      "DELETE",
      `/api/agents/${opened.id}`,
      { expectedRevision: current.revision + 1 },
      204,
    );
  } finally {
    clock.mockRestore();
    await core.dispose();
  }
});

test("creation refuses canonically identical Agent names", async () => {
  const core = await startTestCore();
  const api = apiOf(core);
  try {
    await api.post("/api/agents", { name: "ǰ", engineId: "fake" }, 201);
    expect(
      await api.refused("POST", "/api/agents", { name: " J\u030c ", engineId: "fake" }, 409),
    ).toContain("already exists");
  } finally {
    await core.dispose();
  }
});
