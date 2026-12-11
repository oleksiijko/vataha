// Preloaded by `bun test` (bunfig.toml): git in tests reads no configuration but each test
// repository's own, so the developer's ~/.gitconfig (push.followTags, url rewrites, hooks,
// signing) can never change a result.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
