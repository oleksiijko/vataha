// Preloaded by `bun test` (bunfig.toml): git in tests reads no configuration but each test
// repository's own, so the developer's ~/.gitconfig (push.followTags, url rewrites, hooks,
// signing) can never change a result.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "vataha-gitconfig-"));
const empty = join(dir, "gitconfig");
writeFileSync(empty, "");
process.env.GIT_CONFIG_GLOBAL = empty;
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
