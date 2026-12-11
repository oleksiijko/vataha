import type { Engine } from "./contracts";

/** Setup may act only through its proposal tools. Installation alone is insufficient. */
export function setupEngineAvailability(
  engine: Pick<Engine, "driver" | "toolsOff" | "status">,
): "ready" | "not-installed" | "unsupported" {
  if (engine.driver !== "acp" || engine.toolsOff === undefined) return "unsupported";
  return engine.status?.installed === true ? "ready" : "not-installed";
}
