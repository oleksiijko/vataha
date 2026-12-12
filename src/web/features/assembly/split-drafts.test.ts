import { expect, test } from "bun:test";
import { getSplitDraft, type SplitDraft, saveSplitDraft } from "./split-drafts";

test("drafts belong to their source task; only a successful creation clears one", () => {
  const draft: SplitDraft = {
    parts: [{ ref: "a", prompt: "First part", dependsOn: [] }],
    contract: "Keep the API.",
    baseBranch: "main",
    start: false,
  };
  saveSplitDraft("first", draft);
  saveSplitDraft("second", { ...draft, contract: "Another contract" });
  expect(getSplitDraft("first")).toEqual(draft);
  saveSplitDraft("second", null);
  expect(getSplitDraft("second")).toBeUndefined();
  expect(getSplitDraft("first")).toEqual(draft);
  saveSplitDraft("first", null);
  expect(getSplitDraft("first")).toBeUndefined();
});
