import type { Engine } from "./contracts";

export const KNOWN_ENGINE_KINDS = new Set([
  "claude-code",
  "codex",
  "gemini",
  "cursor",
  "antigravity",
  "grok-build",
  "fake",
]);
export function engineKind(engine: Pick<Engine, "id" | "exec" | "account">): string | null {
  const id = engine.account?.engineId ?? engine.id;
  return engine.exec?.adapter ?? (KNOWN_ENGINE_KINDS.has(id) ? id : null);
}

export function supportsWorkspaceEdits(
  engine: Pick<Engine, "driver" | "exec"> | null | undefined,
): boolean {
  return engine?.driver === "exec" && engine.exec?.adapter === "codex";
}
