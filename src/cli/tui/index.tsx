import { parseArgs } from "node:util";
import { stateSchema } from "@shared/contracts";
import { render } from "ink";
import { createApiClient } from "../client";
import { selectEntity } from "../commands";
import { Dashboard } from "./dashboard";
import { createTuiLive } from "./live";

export async function runTui(args: string[], port: number, token: string): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: { project: { type: "string" }, "no-open": { type: "boolean" } },
    strict: true,
  });
  if (positionals.length) throw new Error("Use vataha tui [--project ID|NAME] [--no-open].");
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      "The TUI needs an interactive terminal. Use vataha ls or vataha logs TASK instead.",
    );
  const controller = new AbortController();
  const api = createApiClient(port, token, controller.signal);
  const initialProject = values.project
    ? selectEntity(
        (await api("GET", "/api/state", stateSchema)).projects,
        values.project,
        "project",
      ).id
    : null;
  const live = createTuiLive(api, port, token);
  const app = render(<Dashboard api={api} live={live} initialProject={initialProject} />, {
    alternateScreen: true,
    exitOnCtrlC: true,
  });
  const stop = () => app.unmount();
  process.once("SIGTERM", stop);
  process.once("SIGHUP", stop);
  try {
    live.start();
    await app.waitUntilExit();
  } finally {
    live.close();
    controller.abort();
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGHUP", stop);
    app.cleanup();
  }
}
