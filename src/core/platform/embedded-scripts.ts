import { join } from "node:path";
import { isPackaged } from "./resources";

export function embeddedScriptArgs(name: "fake-engine" | "fake-cli"): string[] {
  if (isPackaged()) return [name];
  return [
    join(
      import.meta.dir,
      "../engines",
      name === "fake-engine" ? "fake/agent.ts" : "exec/fake-cli.ts",
    ),
  ];
}

/** Dispatch before CLI parsing, which otherwise mistakes a helper's --version for its own. */
export async function dispatchEmbeddedScript(
  argv: string[],
  loaders: Record<
    "fake-engine" | "fake-cli" | "launch-stdio" | "mcp-shim",
    () => Promise<unknown>
  > = {
    "fake-engine": () => import("../engines/fake/agent"),
    "fake-cli": () => import("../engines/exec/fake-cli"),
    "launch-stdio": () => import("../engines/exec/launch-stdio"),
    "mcp-shim": () => import("../../cli/index"),
  },
): Promise<boolean> {
  const command = argv[2];
  if (!command || !Object.hasOwn(loaders, command)) return false;
  const name = command as keyof typeof loaders;
  if (name !== "mcp-shim") argv.splice(2, 1);
  await loaders[name]();
  return true;
}
