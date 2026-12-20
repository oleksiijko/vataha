// Preloaded by `bun test` (bunfig.toml): git in tests reads no configuration but each test
// repository's own, so the developer's ~/.gitconfig (push.followTags, url rewrites, hooks,
// signing) can never change a result.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

// Playwright finds its browsers through the home folder replaced below; pin the real location.
process.env.PLAYWRIGHT_BROWSERS_PATH ??=
  process.platform === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright");

const dir = mkdtempSync(join(tmpdir(), "vataha-gitconfig-"));
const empty = join(dir, "gitconfig");
// All engine fixtures inherit a disposable home, even when a test forgets an override.
Object.assign(process.env, {
  HOME: dir,
  USERPROFILE: dir,
  XDG_CONFIG_HOME: join(dir, ".config"),
  XDG_DATA_HOME: join(dir, ".local", "share"),
  XDG_CACHE_HOME: join(dir, ".cache"),
  APPDATA: join(dir, "AppData", "Roaming"),
  LOCALAPPDATA: join(dir, "AppData", "Local"),
  CLAUDE_CONFIG_DIR: join(dir, ".claude"),
  CODEX_HOME: join(dir, ".codex"),
  GEMINI_CLI_HOME: dir,
});
writeFileSync(empty, "");
process.env.GIT_CONFIG_GLOBAL = empty;
process.env.GIT_CONFIG_NOSYSTEM = "1";
// Git also inherits command-scope configuration from a parent CLI or IDE.
process.env.GIT_CONFIG_COUNT = "0";
delete process.env.GIT_CONFIG_PARAMETERS;
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
