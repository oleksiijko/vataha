import type { NewAssemblyPart } from "@shared/contracts";

export interface SplitDraft {
  parts: NewAssemblyPart[];
  contract: string;
  baseBranch: string;
  start: boolean;
}

// Like New task, a draft lasts until creation, even when its page unmounts.
const drafts = new Map<string, SplitDraft>();
export const getSplitDraft = (taskId: string) => drafts.get(taskId);
export function saveSplitDraft(taskId: string, draft: SplitDraft | null): void {
  if (draft) drafts.set(taskId, draft);
  else drafts.delete(taskId);
}
