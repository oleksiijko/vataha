// Starts a stdio MCP server for a command-line engine that can hand a server only variables
// from its own environment. `bun launch-stdio.ts --env NAME=HIDDEN … -- command arg…` gives the
// server each HIDDEN variable's value under NAME and drops the hidden names, so a
// connection's variables (its PATH, its password) reach that server only, never the engine
// or the commands its agent runs. Run with the core's own runtime; no shell.
import { resolveExecutable, STOP_SIGNALS } from "../../platform/process";

const IS_WINDOWS = process.platform === "win32";

function fail(message: string): never {
  console.error(`launch-stdio: ${message}`);
  process.exit(2);
}

if (process.argv[2] !== "--env") fail("expected --env before the variable mappings");
const argv = process.argv.slice(3);
const split = argv.indexOf("--");
const [command, ...args] = split < 0 ? [] : argv.slice(split + 1);
if (command === undefined) fail("usage: launch-stdio.ts --env NAME=HIDDEN … -- command arg…");

const env: Record<string, string | undefined> = { ...process.env };
const hidden: string[] = [];
for (const pair of argv.slice(0, split)) {
  const at = pair.indexOf("=");
  if (at <= 0 || at === pair.length - 1) fail(`"${pair}" is not NAME=HIDDEN`);
  const name = pair.slice(0, at);
  const from = pair.slice(at + 1);
  hidden.push(from);
  // A copied Windows environment keeps each variable's own casing: replace, never add a twin.
  if (IS_WINDOWS) {
    for (const key of Object.keys(env))
      if (key.toUpperCase() === name.toUpperCase()) delete env[key];
  }
  env[name] = process.env[from];
}
for (const name of hidden) delete env[name];

const child = Bun.spawn([resolveExecutable(command, env) ?? command, ...args], {
  env,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  windowsHide: true,
});
for (const signal of STOP_SIGNALS) process.on(signal, () => child.kill(signal));
process.exit(await child.exited);
