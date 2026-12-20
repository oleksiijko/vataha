import "../src/test-setup";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { createApiClient } from "../src/cli/client";
import { eventually } from "../src/core/config/test-api";
import { OWN_PROCESS_GROUP, stopProcessTree } from "../src/core/platform/process";
import { makeTempDir } from "../src/core/testing";
import { agentSchema, itemsPageSchema, projectSchema, taskSchema } from "../src/shared/contracts";

async function smoke() {
  const source = process.argv[2];
  if (!source) throw new Error("Usage: bun scripts/smoke-package.ts EXECUTABLE");
  const folder = makeTempDir("vataha-package-smoke-");
  const executable = join(folder, basename(source));
  const data = join(folder, "data");
  const projectPath = join(folder, "project");
  const port = Number(process.env.VATAHA_E2E_PORT ?? 4851);
  if (!Number.isInteger(port) || port < 1024 || [4317, 4318, 4747, 5173, 5174].includes(port))
    throw new Error("Choose a test port");
  copyFileSync(resolve(source), executable);
  mkdirSync(projectPath);
  const env = {
    ...process.env,
    VATAHA_DATA_DIR: data,
    VATAHA_PORT: String(port),
    VATAHA_FAKE_ENGINE: "1",
  };
  const server = Bun.spawn([executable, "--no-open"], {
    cwd: folder,
    env,
    detached: OWN_PROCESS_GROUP,
    stdout: "ignore",
    stderr: "pipe",
  });
  let terminal: ReturnType<typeof Bun.spawn> | undefined;
  const errors = new Response(server.stderr).text();
  try {
    await eventually(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        return response.ok ? true : undefined;
      } catch {
        if (server.exitCode !== null) throw new Error("Packaged server exited before health");
        return undefined;
      }
    }, "packaged health");
    console.log("PASS: start and health outside repository");
    const api = createApiClient(port, readFileSync(join(data, "token"), "utf8").trim());
    const project = await api("POST", "/api/projects", projectSchema, {
      path: projectPath,
      name: "Packaged project",
    });
    const agent = await api("POST", "/api/agents", agentSchema, {
      name: "Packaged agent",
      engineId: "fake",
    });
    const task = await api("POST", "/api/tasks", taskSchema, {
      projectId: project.id,
      agentId: agent.id,
      title: "Packaged task",
      prompt: "reply: Packaged engine works",
    });
    await api("POST", `/api/tasks/${task.id}/start`, taskSchema);
    await eventually(async () => {
      const items = await api("GET", `/api/tasks/${task.id}/items`, itemsPageSchema);
      return items.items.some(
        (item) => item.kind === "agent_message" && item.text === "Packaged engine works",
      )
        ? true
        : undefined;
    }, "packaged fake task");
    await eventually(
      async () =>
        (await api("GET", "/api/tasks", taskSchema.array())).find((entry) => entry.id === task.id)
          ?.status === "review"
          ? true
          : undefined,
      "packaged task completion",
    );
    console.log("PASS: fake task completed through packaged engine");
    let output = "";
    terminal = Bun.spawn([executable, "tui", "--no-open"], {
      cwd: folder,
      env: { ...env, TERM: "xterm-256color" },
      detached: OWN_PROCESS_GROUP,
      terminal: {
        cols: 80,
        rows: 24,
        data(_terminal, bytes) {
          output += stripVTControlCharacters(bytes.toString());
        },
      },
    });
    await eventually(
      () => (output.includes("Packaged task") ? true : undefined),
      "packaged task list",
    );
    output = "";
    terminal.terminal?.write("\r");
    await eventually(
      () => (output.includes("Packaged engine works") ? true : undefined),
      "packaged terminal output",
    );
    terminal.terminal?.write("q");
    await eventually(() => (terminal?.exitCode === 0 ? true : undefined), "packaged terminal exit");
    console.log("PASS: packaged TUI opened task and quit cleanly");
    const stop = Bun.spawn([executable, "stop"], {
      cwd: folder,
      env,
      stdout: "ignore",
      stderr: "pipe",
    });
    const stopError = new Response(stop.stderr).text();
    if ((await stop.exited) !== 0) throw new Error(`Packaged stop failed: ${await stopError}`);
    await eventually(() => (server.exitCode === 0 ? true : undefined), "packaged server stop");
    console.log("PASS: authenticated stop exited cleanly");
  } finally {
    if (terminal) {
      await stopProcessTree(terminal);
      terminal.terminal?.close();
    }
    await stopProcessTree(server);
    const stderr = await errors;
    if (stderr.trim()) console.error(stderr);
    rmSync(folder, { recursive: true, force: true });
  }
}
try {
  await smoke();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
