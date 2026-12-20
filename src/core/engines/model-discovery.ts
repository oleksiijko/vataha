import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "@shared/contracts";
import { bunChildArgs } from "../platform/bun-child";
import { AcpSession, type EngineChoices } from "./acp-session";
import { DISCOVERY_TIMEOUT_MS } from "./catalog";

/** Open a protocol session without a prompt, project files or MCP servers. */
export async function discoverAcpChoices(engine: Engine, dataDir: string): Promise<EngineChoices> {
  const cwd = await mkdtemp(join(dataDir, "model-discovery-"));
  let session: AcpSession | undefined;
  let reported: EngineChoices | undefined;
  let problem: string | undefined;
  let quota: EngineChoices["quota"];
  try {
    const opened = await AcpSession.open({
      launch: engine.launch,
      cwd,
      mcpServers: [],
      resumeId: null,
      model: null,
      mode: null,
      ...(engine.toolsOff ? { meta: engine.toolsOff } : {}),
      bunArgs: () => bunChildArgs(dataDir),
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      handlers: {
        onEvent(event) {
          if (event.type === "quota") quota = event.quota;
          if (event.type === "choices") reported = event.choices;
        },
        onPermission: async () => null,
        onExit(reason) {
          problem = reason;
        },
      },
    });
    session = opened.session;
    if (problem) throw new Error(problem);
    return { ...(reported ?? opened.choices), ...(quota ? { quota } : {}) };
  } finally {
    try {
      await session?.close();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
