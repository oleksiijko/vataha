import type { Engine } from "./contracts";

/** Only these integrations pass skill selections through the launch prompt. */
export function skillEngine(
  engine: Pick<Engine, "id" | "exec">,
): "claude-code" | "codex" | "cursor" | "fake" | null {
  if (engine.id === "claude-code" || engine.id === "fake") return engine.id;
  if (engine.id === "codex" || engine.exec?.adapter === "codex") return "codex";
  if (engine.id === "cursor" || engine.exec?.adapter === "cursor") return "cursor";
  return null;
}
