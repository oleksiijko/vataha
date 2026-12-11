// Bun loads `.env`, `.env.local` and `.env.<NODE_ENV>[.local]` from the folder it starts in,
// before any of Vataha's code runs. Vataha never reads them: a repository's `.env` could
// otherwise point the GitHub token at another server, or run a command on push through
// GIT_SSH_COMMAND (docs/ARCHITECTURE.md, section 12). The CLI's shebang turns the loading off;
// started any other way beside such a file, Vataha refuses to start.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const ENV_FILE_REFUSAL =
  "Vataha was started from a folder with a .env file. It never reads .env files: start it from another folder, or run `bun --no-env-file …`.";

/** What Bun would load, for a folder that cannot be listed. */
const KNOWN = [".env", ".env.local"].concat(
  ["development", "production", "test"].flatMap((mode) => [`.env.${mode}`, `.env.${mode}.local`]),
);

const isEnvFile = (name: string) => {
  const lower = name.toLowerCase();
  return lower === ".env" || lower.startsWith(".env.");
};

/**
 * The refusal when Bun may have loaded a `.env` file from `cwd`, else null. `execArgv` is
 * Bun's own arguments (`process.execArgv`): `--no-env-file` there means nothing was loaded.
 * Every `.env.*` name counts, more than Bun reads, so a refusal never depends on NODE_ENV.
 */
export function envFileRefusal(cwd: string, execArgv: readonly string[]): string | null {
  if (execArgv.includes("--no-env-file")) return null;
  let names: string[];
  try {
    names = readdirSync(cwd);
  } catch {
    // A folder that can be entered but not listed: Bun can still open a file in it by name.
    names = KNOWN.filter((name) => existsSync(join(cwd, name)));
  }
  return names.some(isEnvFile) ? ENV_FILE_REFUSAL : null;
}
