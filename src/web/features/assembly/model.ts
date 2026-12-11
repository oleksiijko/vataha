import type { Assembly, AssemblyPart, LandingStatus, PartState } from "@shared/contracts";

export const PART_STATE: Record<
  PartState,
  { label: string; hint: string; tone: "outline" | "info" | "success" | "warning" | "danger" }
> = {
  todo: { label: "To do", hint: "This part has not started.", tone: "outline" },
  waiting: { label: "Waiting", hint: "Starts after its dependencies land.", tone: "outline" },
  blocked: {
    label: "Blocked",
    hint: "A dependency was removed. Start anyway or remove that dependency.",
    tone: "warning",
  },
  working: { label: "Working", hint: "The agent is working on this part.", tone: "info" },
  queued: {
    label: "Queued",
    hint: "Waiting for its turn to land. Paused integration holds the queue.",
    tone: "outline",
  },
  landing: {
    label: "Landing",
    hint: "Syncing and checking the combined code before advancing the integration branch.",
    tone: "info",
  },
  landed: {
    label: "Landed",
    hint: "All committed work from this part is on the integration branch.",
    tone: "success",
  },
  unlanded: {
    label: "Not landed",
    hint: "This part has work that has not landed.",
    tone: "outline",
  },
  conflict: {
    label: "Conflict",
    hint: "The changes conflict with integrated work. The agent can resolve them.",
    tone: "warning",
  },
  checks_failed: {
    label: "Checks failed",
    hint: "The combined checks failed. The integration branch did not advance.",
    tone: "danger",
  },
  held: {
    label: "Held",
    hint: "Integration needs your decision. Read the reason before acting.",
    tone: "warning",
  },
  excluded: {
    label: "Excluded",
    hint: "This part no longer lands. What it already landed stays.",
    tone: "outline",
  },
};

export const LANDING_STATUS: Record<
  LandingStatus,
  { label: string; tone: "outline" | "info" | "success" | "warning" | "danger" }
> = {
  queued: { label: "Queued", tone: "outline" },
  running: { label: "Landing", tone: "info" },
  landed: { label: "Landed", tone: "success" },
  conflict: { label: "Conflict", tone: "warning" },
  checks_failed: { label: "Checks failed", tone: "danger" },
  held_resolution: { label: "Resolution needs approval", tone: "warning" },
  refused: { label: "Refused", tone: "warning" },
  interrupted: { label: "Interrupted", tone: "warning" },
  skipped: { label: "Skipped", tone: "outline" },
};

export function readyToFinish(assembly: Pick<Assembly, "parts">): boolean {
  return (
    assembly.parts.length > 0 &&
    assembly.parts.every((part) => part.state === "landed" || part.state === "excluded")
  );
}

export function landedCount(parts: readonly AssemblyPart[]): string {
  return `${parts.filter((part) => part.state === "landed").length} of ${parts.length} landed`;
}
