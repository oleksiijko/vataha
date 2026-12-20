import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { agentSchema, itemsPageSchema, projectSchema, taskSchema } from "@shared/contracts";
import { eventually } from "../../core/config/test-api";
import { OWN_PROCESS_GROUP, stopProcessTree } from "../../core/platform/process";
import { makeTempDir, startTestCore } from "../../core/testing";
import { createApiClient } from "../client";

// Bun's PTY API is POSIX-only; Windows retains the stream-based editor/live tests.
test.skipIf(process.platform === "win32")(
  "scripted terminal lists, opens, composes and quits",
  async () => {
    const core = await startTestCore();
    const folder = makeTempDir("tui-project-");
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const api = createApiClient(core.port, core.token);
      const project = await api("POST", "/api/projects", projectSchema, {
        path: folder,
        name: "Terminal project",
      });
      const agent = await api("POST", "/api/agents", agentSchema, {
        name: "Terminal agent",
        engineId: "fake",
      });
      const task = await api("POST", "/api/tasks", taskSchema, {
        projectId: project.id,
        agentId: agent.id,
        title: "Terminal task",
        prompt: "reply: Terminal original output",
      });
      await api("POST", `/api/tasks/${task.id}/start`, taskSchema);
      await eventually(async () =>
        (await api("GET", "/api/tasks", taskSchema.array())).find((entry) => entry.id === task.id)
          ?.status === "review"
          ? true
          : undefined,
      );
      let output = "";
      child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          join(import.meta.dir, "../index.ts"),
          "tui",
          "--no-open",
        ],
        {
          cwd: folder,
          detached: OWN_PROCESS_GROUP,
          env: {
            ...process.env,
            VATAHA_DATA_DIR: core.config.dataDir,
            VATAHA_PORT: String(core.port),
            VATAHA_FAKE_ENGINE: "1",
            TERM: "xterm-256color",
          },
          terminal: {
            cols: 80,
            rows: 24,
            data(_terminal, data) {
              output += stripVTControlCharacters(data.toString());
            },
          },
        },
      );
      const terminal = child.terminal;
      if (!terminal) throw new Error("The child has no terminal");
      await eventually(() => (output.includes("Terminal task") ? true : undefined), "task list");
      output = "";
      terminal.write("\r");
      await eventually(
        () => (output.includes("Terminal original output") ? true : undefined),
        "task output",
      );
      terminal.write("m");
      await eventually(() => (output.includes("Message") ? true : undefined), "composer");
      terminal.write("\x1b[200~reply: Terminal follow-up\x1b[201~");
      await eventually(
        () => (output.includes("reply: Terminal follow-up") ? true : undefined),
        "draft",
      );
      terminal.write("\r");
      await eventually(async () => {
        const page = await api("GET", `/api/tasks/${task.id}/items`, itemsPageSchema);
        return page.items.some(
          (item) => item.kind === "agent_message" && item.text === "Terminal follow-up",
        )
          ? true
          : undefined;
      }, "submitted follow-up");
      terminal.write("q");
      await eventually(() => (child?.exitCode === 0 ? true : undefined), "clean terminal exit");
      expect(await child.exited).toBe(0);
      expect(output).not.toContain("Error:");
    } finally {
      if (child) {
        await stopProcessTree(child);
        child.terminal?.close();
      }
      await core.dispose();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
