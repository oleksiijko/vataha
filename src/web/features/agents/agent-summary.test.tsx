import { expect, test } from "bun:test";
import { launchSnapshotSchema } from "@shared/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { sampleEngine, sampleState } from "@/app/preview/sample-data";
import { AgentSummary } from "./AgentSummary";

test("retained summaries show requested, effective and unknown values distinctly", () => {
  const agent = sampleState(1).agents[0];
  if (!agent) throw new Error("Missing fixture Agent");
  const launch = launchSnapshotSchema.parse({
    ...agent,
    agentId: agent.id,
    sessionId: "session00001",
    engineLabel: "Fake",
    driver: "acp",
    model: "does-not-exist",
    engineMode: "ultra",
    effectiveModel: "fake-small",
    effectiveMode: "default",
  });
  const html = renderToStaticMarkup(<AgentSummary settings={launch} />);
  expect(html).toContain("Requested does-not-exist — the engine is using fake-small");
  expect(html).toContain("Requested ultra — the engine is using default");
  expect(
    renderToStaticMarkup(<AgentSummary settings={{ ...launch, effectiveMode: null }} />),
  ).toContain("Requested ultra — the engine is using unknown");
});

test("an Ask first command-line session is read-only even after the engine switches to ACP", () => {
  const state = sampleState(1);
  const agent = state.agents[0];
  const engine = sampleEngine("codex");
  if (!agent) throw new Error("Missing launch fixtures");
  const launch = launchSnapshotSchema.parse({
    ...agent,
    agentId: agent.id,
    sessionId: "session00001",
    engineLabel: "Codex",
    driver: "exec",
    autonomy: "ask",
    effectiveModel: null,
    effectiveMode: null,
  });
  const html = renderToStaticMarkup(
    <AgentSummary settings={launch} engine={{ ...engine, driver: "acp" }} />,
  );
  expect(html).toContain("Read-only");
  expect(html).not.toContain("Asks first");
  expect(html).toContain("unknown");
  expect(
    renderToStaticMarkup(<AgentSummary settings={{ ...launch, autonomy: "free" }} />),
  ).toContain("Works freely");
});
