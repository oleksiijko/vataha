#!/usr/bin/env -S bun --no-env-file --config=/dev/null
import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { healthSchema } from "@shared/contracts";
import { runtimeIdentitySchema } from "@shared/install";
import pkg from "../../package.json" with { type: "json" };
import { readToken } from "../core/http/auth";
import { type CoreConfig, configFromEnv, serveUntilSignal } from "../core/main";
import { headersFromEnv, runMcpShim } from "../core/mcp/shim";
import { autostartStatus, cliCommand, setAutostart } from "../core/platform/autostart";
import { bunChildArgs } from "../core/platform/bun-child";
import { envFileRefusal } from "../core/platform/env-files";
import { resolveExecutable } from "../core/platform/process";
import { readRuntimeState, runtimePaths } from "../core/platform/runtime-state";
import { createApiClient } from "./client";
import { COMMAND_HELP, isApiCommand, parseCommand, runCommand } from "./commands";

const HELP = `Vataha ${pkg.version} — run a crew of coding agents.

Usage:
  vataha [--no-open]   Start Vataha and open it in the browser
  vataha start --background [--no-open]
                       Start detached, logging to the data folder
  vataha tui [--project ID|NAME] [--no-open]
                       Open the terminal task list and live output
  vataha stop          Stop this data folder’s running app
  vataha status        Say whether Vataha is running
  vataha open          Open the running app
  vataha logs          Print the log path and last 50 lines
  vataha autostart on|off|status
                       Manage start at login for this user
  vataha mcp-shim <url>
                       Bridge a stdio MCP client to an HTTP MCP server (engines use it)
  vataha --help        Show this help
  vataha --version     Print the version

Environment:
  VATAHA_PORT       Port for the core (default 4747)
  VATAHA_DATA_DIR   Where Vataha keeps its data (default ~/.vataha)
${COMMAND_HELP}`;

class UsageError extends Error {}

type Command =
  | { name: "start"; open: boolean; background: boolean }
  | { name: "stop" | "open" | "logs" }
  | { name: "autostart"; action: "on" | "off" | "status" }
  | { name: "status" }
  | { name: "mcp-shim"; url: URL }
  | { name: "help" }
  | { name: "version" };

function parseArgs(args: string[]): Command {
  if (args.includes("--help") || args.includes("-h")) return { name: "help" };
  if (args.includes("--version") || args.includes("-v")) return { name: "version" };
  const [first, ...rest] = args;
  if (first === "autostart") {
    const [action] = rest;
    if (rest.length !== 1 || (action !== "on" && action !== "off" && action !== "status"))
      throw new UsageError("Use autostart on|off|status");
    return { name: "autostart", action };
  }
  if (first === "status" || first === "stop" || first === "open" || first === "logs") {
    if (rest.length > 0) throw new UsageError(`"status" takes no options, got ${rest.join(" ")}`);
    return { name: first };
  }
  if (first === "mcp-shim") {
    const [url, ...extra] = rest;
    if (url === undefined || extra.length > 0) {
      throw new UsageError(`"mcp-shim" takes one URL, got ${rest.length} arguments`);
    }
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
      throw new UsageError(`"mcp-shim" needs an http or https URL, got "${url}"`);
    }
    return { name: "mcp-shim", url: new URL(url) };
  }
  let open = true;
  let background = false;
  for (const arg of first === "start" ? rest : args) {
    if (arg === "--background") background = true;
    else if (arg === "--no-open") open = false;
    else if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}`);
    else throw new UsageError(`Unknown command "${arg}"`);
  }
  return { name: "start", open, background };
}

/** The version of the Vataha core answering on the port, or null when none does. */
async function runningVersion(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1_000),
    });
    const health = healthSchema.safeParse(await response.json());
    return health.success ? health.data.version : null;
  } catch {
    // Nothing listening, or something that is not Vataha: either way, no running core.
    return null;
  }
}

async function openBrowser(url: string): Promise<void> {
  const argv: [string, ...string[]] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    const child = Bun.spawn([resolveExecutable(argv[0]) ?? argv[0], ...argv.slice(1)], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await child.exited) === 0) return;
  } catch {
    // Reported below.
  }
  console.log("Could not open a browser. Run vataha open from a desktop session.");
}

/** Whether the core on the port accepts this token, i.e. uses the same data folder. */
async function acceptsToken(port: number, token: string): Promise<boolean> {
  const response = await fetch(`http://127.0.0.1:${port}/api/state`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(2_000),
  });
  return response.ok;
}

/** Authenticate the saved instance before using its port or requesting shutdown. */
async function running(
  config: CoreConfig,
): Promise<{ port: number; token: string; version: string } | null> {
  const state = readRuntimeState(config.dataDir);
  const port = state?.port ?? config.port;
  const version = await runningVersion(port);
  if (version === null) return null;
  const token = readToken(config.dataDir);
  if (token === null || !(await acceptsToken(port, token))) {
    throw new Error(
      `Port ${port} belongs to another data folder. Set VATAHA_PORT or stop its app.`,
    );
  }
  if (state) {
    const response = await fetch(`http://127.0.0.1:${port}/api/runtime`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2_000),
    });
    const identity = runtimeIdentitySchema.parse(await response.json());
    if (identity.instanceId !== state.instanceId || identity.pid !== state.pid) {
      throw new Error(
        `The saved instance in ${runtimePaths(config.dataDir).state} does not match the running app. No process was stopped.`,
      );
    }
  }
  return { port, token, version };
}

async function showRunning(config: CoreConfig, open: boolean | "recover"): Promise<boolean> {
  const instance = await running(config);
  if (!instance) return false;
  const url = config.devUiOrigin ? `${config.devUiOrigin}/` : `http://127.0.0.1:${instance.port}/`;
  console.log(`Vataha ${instance.version} is running at ${url}`);
  // Explicit "vataha open" can recover when the OS blocks automatic verification.
  if (open) await openBrowser(open === "recover" ? `${url}#token=${instance.token}` : url);
  return true;
}

async function start(config: CoreConfig, open: boolean, background: boolean): Promise<void> {
  if (await showRunning(config, open)) return;
  if (!background) {
    const core = await serveUntilSignal(config);
    console.log(`Vataha ${pkg.version} is running at ${core.url}. Press Ctrl+C to stop.`);
    if (open) await openBrowser(core.uiUrl);
    return;
  }
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  bunChildArgs(config.dataDir);
  const log = runtimePaths(config.dataDir).log;
  const descriptor = openSync(log, "a", 0o600);
  const [command, ...args] = cliCommand(config.dataDir);
  let failed: Error | null = null;
  try {
    const child = spawn(resolveExecutable(command) ?? command, [...args, "start", "--no-open"], {
      cwd: config.dataDir,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", descriptor, descriptor],
      env: { ...process.env, VATAHA_DATA_DIR: config.dataDir, VATAHA_PORT: String(config.port) },
    });
    child.on("error", (error) => {
      failed = error;
    });
    child.unref();
  } finally {
    closeSync(descriptor);
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (failed) throw failed;
    if (await showRunning(config, open)) {
      console.log(`Log: ${log}\nPID and port: ${runtimePaths(config.dataDir).state}`);
      return;
    }
    await Bun.sleep(100);
  }
  throw new Error(`Vataha did not become ready. Run vataha logs (${log}).`);
}

async function stop(config: CoreConfig): Promise<void> {
  const instance = await running(config);
  const state = readRuntimeState(config.dataDir);
  if (!instance) {
    console.log("Vataha is not running.");
    return;
  }
  if (!state) throw new Error("This core has no lifecycle record. Stop it in its terminal.");
  const response = await fetch(`http://127.0.0.1:${instance.port}/api/runtime/stop`, {
    method: "POST",
    headers: { Authorization: `Bearer ${instance.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ instanceId: state.instanceId }),
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok)
    throw new Error(`The core refused to stop (HTTP ${response.status}). Run vataha status.`);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (readRuntimeState(config.dataDir)?.instanceId !== state.instanceId) {
      console.log("Vataha stopped.");
      return;
    }
    await Bun.sleep(100);
  }
  throw new Error(
    "Vataha is still stopping. Run vataha logs for details; no PID was force-killed.",
  );
}

function logs(config: CoreConfig): void {
  const path = runtimePaths(config.dataDir).log;
  console.log(`Log: ${path}`);
  if (!existsSync(path)) {
    console.log("No background log yet. Use vataha start --background.");
    return;
  }
  const descriptor = openSync(path, "r");
  try {
    const size = fstatSync(descriptor).size;
    const bytes = Buffer.alloc(Math.min(size, 64 * 1024));
    const count = readSync(descriptor, bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.subarray(0, count).toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (size > bytes.length) lines.shift();
    console.log(lines.slice(-50).join("\n"));
  } finally {
    closeSync(descriptor);
  }
}

async function main(args: string[]): Promise<number> {
  // The core starts the shim in task folders, with nothing of its own in the environment.
  const refusal = args[0] === "mcp-shim" ? null : envFileRefusal(process.cwd(), process.execArgv);
  if (refusal) {
    console.error(refusal);
    return 1;
  }
  if (args[0] === "tui" && !args.includes("--help") && !args.includes("-h")) {
    const instance = await running(configFromEnv());
    if (!instance)
      throw new Error("Vataha core is not running. Run vataha start --no-open, then retry.");
    const { runTui } = await import("./tui");
    await runTui(args.slice(1), instance.port, instance.token);
    return 0;
  }
  if (isApiCommand(args) && !args.includes("--help") && !args.includes("-h")) {
    parseCommand(args);
    const instance = await running(configFromEnv());
    if (!instance)
      throw new Error("Vataha core is not running. Run vataha start --no-open, then retry.");
    await runCommand(args, createApiClient(instance.port, instance.token));
    return 0;
  }
  const command = parseArgs(args);
  switch (command.name) {
    case "help":
      console.log(HELP);
      return 0;
    case "version":
      console.log(pkg.version);
      return 0;
    case "status": {
      const config = configFromEnv();
      if (await showRunning(config, false)) return 0;
      console.log(
        `Vataha is not running on port ${readRuntimeState(config.dataDir)?.port ?? config.port}.`,
      );
      return 1;
    }
    case "open":
      if (!(await showRunning(configFromEnv(), "recover")))
        throw new Error("Vataha is not running. Run vataha start.");
      return 0;
    case "stop":
      await stop(configFromEnv());
      return 0;
    case "logs":
      logs(configFromEnv());
      return 0;
    case "autostart": {
      const config = configFromEnv();
      const result =
        command.action === "status"
          ? autostartStatus(config.dataDir, config.port)
          : setAutostart(config.dataDir, config.port, command.action === "on");
      console.log(result.message);
      for (const file of result.files) console.log(file);
      return 0;
    }
    case "start":
      await start(configFromEnv(), command.open, command.background);
      return 0;
    case "mcp-shim":
      // Stdout belongs to the MCP client: only JSON-RPC lines go there.
      await runMcpShim(
        command.url,
        {
          input: process.stdin,
          write: (text) => process.stdout.write(text),
          log: (text) => process.stderr.write(`${text}\n`),
        },
        { headers: headersFromEnv(process.env.VATAHA_MCP_HEADERS) },
      );
      return 0;
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code !== 0) process.exit(code);
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`${error.message}. Run "vataha --help" for usage.`);
    process.exit(2);
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(process.argv.includes("--json") ? JSON.stringify({ error: message }) : message);
  process.exit(1);
}
