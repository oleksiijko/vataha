import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { makeTempDir } from "../testing";
import { isProcessRunning, killProcess, OWN_PROCESS_GROUP, stopProcessTree } from "./process";

test("killing the Playwright runner releases every core port and its fake engine", async () => {
  const root = makeTempDir("vataha-runner-death-");
  const ready = join(root, "ready.json");
  const port = Number(process.env.VATAHA_E2E_PORT ?? 4871);
  const ports = [port];
  while (ports.length < 10) {
    let next = (ports.at(-1) ?? port) + 100;
    while (next === 5060 || next === 5061) next += 100;
    ports.push(next);
  }
  const runner = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      resolve("node_modules/@playwright/test/cli.js"),
      "test",
      "-c",
      "e2e/lifetime.config.ts",
      "--workers=1",
    ],
    {
      env: { ...process.env, VATAHA_E2E_DATA_DIR: root, VATAHA_E2E_PORT: String(port) },
      stdout: "pipe",
      stderr: "pipe",
      detached: OWN_PROCESS_GROUP,
    },
  );
  const errors = new Response(runner.stderr).text();
  const output = new Response(runner.stdout).text();
  try {
    const deadline = Date.now() + 30_000;
    while (!existsSync(ready) && runner.exitCode === null && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    if (!existsSync(ready)) {
      await stopProcessTree(runner, 1_000);
      throw new Error(
        `Runner did not become ready: ${(await output).slice(-2_000)} ${(await errors).slice(-2_000)}`,
      );
    }
    const { enginePid } = z
      .object({ enginePid: z.number().int().min(2) })
      .parse(JSON.parse(readFileSync(ready, "utf8")));
    expect(isProcessRunning(enginePid)).toBe(true);
    // Kill only the runner. A tree kill here would hide the orphan bug.
    await killProcess(runner);
    const exitDeadline = Date.now() + 10_000;
    while (isProcessRunning(enginePid) && Date.now() < exitDeadline) await Bun.sleep(50);
    expect(isProcessRunning(enginePid)).toBe(false);
    for (const serverPort of ports) {
      // Binding proves release; each server's parent check runs on its own interval.
      for (;;) {
        try {
          const server = Bun.serve({
            hostname: "127.0.0.1",
            port: serverPort,
            fetch: () => new Response(),
          });
          await server.stop(true);
          break;
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "EADDRINUSE" ||
            Date.now() >= exitDeadline
          )
            throw error;
          await Bun.sleep(50);
        }
      }
    }
  } finally {
    await stopProcessTree(runner, 1_000);
    const stderr = await errors;
    await output;
    if (runner.exitCode && !runner.signalCode) console.error(stderr.slice(-2_000));
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);
