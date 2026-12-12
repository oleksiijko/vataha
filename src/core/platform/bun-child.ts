// A Bun that Vataha starts itself in a task folder. Bun reads two things from the folder it
// starts in: `.env` files, whose variables fill the ones not already set, and `bunfig.toml`,
// whose `preload` runs code before the entry point (and whose `define` rewrites it). The task
// folder is the user's repository, possibly an untrusted clone, so such a Bun is started with
// the arguments below. Checked on Bun 1.4.3 (docs/ARCHITECTURE.md section 18).
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPackaged } from "./resources";

/** The empty config in the data folder that a Bun child reads instead of the folder's. */
export const EMPTY_BUN_CONFIG = "empty-bunfig.toml";

/**
 * The arguments that go before the script of a Bun Vataha starts (`process.execPath`):
 * `--no-env-file`, and `--config=` naming the empty config, written again when it is missing.
 * Only the `=` form works (`--config <path>` runs the path as the script). A config missing
 * when Bun starts makes Bun exit with an error; it never falls back to the folder's own.
 */
export function bunChildArgs(dataDir: string, externalScript = false): string[] {
  if (isPackaged() && !externalScript) return [];
  const config = join(dataDir, EMPTY_BUN_CONFIG);
  if (!existsSync(config)) writeFileSync(config, "", { mode: 0o600 });
  return ["--no-env-file", `--config=${config}`];
}
