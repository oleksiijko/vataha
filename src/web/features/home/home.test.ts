import { describe, expect, test } from "bun:test";
import { sampleState } from "@/app/preview/sample-data";
import { getStartedProgress, prefillDraft } from "./home";

describe("Home", () => {
  test("Get started derives every step from current real state", () => {
    const empty = { engines: [], projects: [], tasks: [] };
    expect(getStartedProgress(empty).map((step) => step.done)).toEqual([false, false, false]);
    const state = sampleState(1);
    expect(
      getStartedProgress({ ...empty, projects: state.projects }).map((step) => step.done),
    ).toEqual([false, true, false]);
    expect(getStartedProgress({ ...empty, tasks: state.tasks }).map((step) => step.done)).toEqual([
      false,
      false,
      true,
    ]);
  });
  test("both describe and the Flows prompt entry retain existing unsent work", () => {
    expect(prefillDraft("", new URLSearchParams({ describe: "Build a flow" }))).toBe(
      "Build a flow",
    );
    expect(prefillDraft("My draft", new URLSearchParams({ prompt: "Build a flow" }))).toBe(
      "My draft\nBuild a flow",
    );
    expect(
      prefillDraft("My draft\nBuild a flow", new URLSearchParams({ prompt: "Build a flow" })),
    ).toBe("My draft\nBuild a flow");
    expect(prefillDraft("My draft", new URLSearchParams({ describe: "  " }))).toBe("My draft");
  });
});
