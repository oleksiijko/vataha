#!/usr/bin/env -S bun --no-env-file --config=/dev/null
import { healthSchema } from "@shared/contracts";
import pkg from "../../package.json" with { type: "json" };
import { readToken } from "../core/http/auth";
import { type CoreConfig, configFromEnv, serveUntilSignal } from "../core/main";
import { headersFromEnv, runMcpShim } from "../core/mcp/shim";
import { envFileRefusal } from "../core/platform/env-files";

const HELP = `Vataha ${pkg.version} — run a crew of coding agents.

Usage:
  vataha [--no-open]   Start Vataha and open it in the browser
  vataha status        Say whether Vataha is running
  vataha mcp-shim <url>
                       Bridge a stdio MCP client to an HTTP MCP server (engines use it)
  vataha --help        Show this help
  vataha --version     Print the version

Environment:
  VATAHA_PORT       Port for the core (default 4747)
  VATAHA_DATA_DIR   Where Vataha keeps its data (default ~/.vataha)`;

class UsageError extends Error {}

type Command =
  | { name: "start"; open: boolean }
  | { name: "status" }
  | { name: "mcp-shim"; url: URL }
  | { name: "help" }
  | { name: "version" };

function parseArgs(args: string[]): Command {
  if (args.includes("--help") || args.includes("-h")) return { name: "help" };
  if (args.includes("--version") || args.includes("-v")) return { name: "version" };
  const [first, ...rest] = args;
  if (first === "status") {
    if (rest.length > 0) throw new UsageError(`"status" takes no options, got ${rest.join(" ")}`);
    return { name: "status" };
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
  for (const arg of args) {
    if (arg === "--no-open") open = false;
    else if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}`);
    else throw new UsageError(`Unknown command "${arg}"`);
  }
  return { name: "start", open };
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
  const argv =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    if ((await child.exited) === 0) return;
  } catch {
    // Reported below.
  }
  console.log("Could not open a browser. Open the link above yourself.");
}

/** Whether the core on the port accepts this token, i.e. uses the same data folder. */
async function acceptsToken(port: number, token: string): Promise<boolean> {
  const response = await fetch(`http://127.0.0.1:${port}/api/state`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(2_000),
  });
  return response.ok;
}

async function start(config: CoreConfig, open: boolean): Promise<void> {
  if ((await runningVersion(config.port)) !== null) {
    const token = readToken(config.dataDir);
    if (token === null || !(await acceptsToken(config.port, token))) {
      throw new Error(
        `Vataha already runs on port ${config.port} with a data folder other than ${config.dataDir}. Stop it, or set VATAHA_PORT to start another one.`,
      );
    }
    const url = `http://127.0.0.1:${config.port}/#token=${token}`;
    console.log(`Vataha is already running.\nOpen ${url}`);
    if (open) await openBrowser(url);
    return;
  }
  const core = await serveUntilSignal(config);
  console.log(`Vataha ${pkg.version} is running. Press Ctrl+C to stop.\nOpen ${core.uiUrl}`);
  if (open) await openBrowser(core.uiUrl);
}

async function status(config: CoreConfig): Promise<number> {
  const version = await runningVersion(config.port);
  if (version === null) {
    console.log(`Vataha is not running on port ${config.port}.`);
    return 1;
  }
  console.log(`Vataha ${version} is running at http://127.0.0.1:${config.port}`);
  return 0;
}

async function main(args: string[]): Promise<number> {
  // The core starts the shim in task folders, with nothing of its own in the environment.
  const refusal = args[0] === "mcp-shim" ? null : envFileRefusal(process.cwd(), process.execArgv);
  if (refusal) {
    console.error(refusal);
    return 1;
  }
  const command = parseArgs(args);
  switch (command.name) {
    case "help":
      console.log(HELP);
      return 0;
    case "version":
      console.log(pkg.version);
      return 0;
    case "status":
      return status(configFromEnv());
    case "start":
      await start(configFromEnv(), command.open);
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
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
