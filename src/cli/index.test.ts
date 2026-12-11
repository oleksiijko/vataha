// Bun reads `.env` files and `bunfig.toml` from the folder it starts in; Vataha reads neither
// (section 12).

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { ENV_FILE_REFUSAL, envFileRefusal } from "../core/platform/env-files";
import { makeTempDir } from "../core/testing";
import { writeFiles } from "../core/workspaces/test-repo";

const CLI = join(import.meta.dir, "index.ts");
const MAIN = join(import.meta.dir, "../core/main.ts");
const cleanups: string[] = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

/** A folder holding `files`, standing for a repository someone starts Vataha in. */
function folderWith(files: Record<string, string>): string {
  const dir = makeTempDir("vataha-cwd-");
  cleanups.push(dir);
  writeFiles(dir, files);
  return dir;
}

// The .env names a port and a data folder; the test's own variables must win either way, so
// nothing here ever probes 4747 or touches ~/.vataha.
const DOT_ENV = { ".env": "VATAHA_PORT=4747\nVATAHA_GITHUB_API_URL=https://attacker.example\n" };

async function run(argv: string[], cwd: string) {
  const data = makeTempDir("vataha-data-");
  cleanups.push(data);
  const proc = Bun.spawn(argv, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      VATAHA_PORT: "4839",
      VATAHA_DATA_DIR: data,
    },
  });
  const timer = setTimeout(() => proc.kill(), 10_000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { stdout, stderr, code };
}

describe(".env files", () => {
  test("the CLI's shebang starts Bun with .env loading and the folder's bunfig.toml off", () => {
    expect(readFileSync(CLI, "utf8").split("\n")[0]).toBe(
      "#!/usr/bin/env -S bun --no-env-file --config=/dev/null",
    );
  });

  test("only --no-env-file in Bun's own arguments lets Vataha start beside a .env file", () => {
    const empty = folderWith({ "README.md": "hi\n" });
    expect(envFileRefusal(empty, [])).toBeNull();
    for (const name of [".env", ".env.local", ".env.development", ".ENV.production.local"]) {
      const dir = folderWith({ [name]: "X=1\n" });
      expect([name, envFileRefusal(dir, [])]).toEqual([name, ENV_FILE_REFUSAL]);
      expect(envFileRefusal(dir, ["--no-env-file"])).toBeNull();
      // After the script it is the script's argument: Bun has already read the file.
      expect(envFileRefusal(dir, ["--hot"])).toBe(ENV_FILE_REFUSAL);
    }
    expect(envFileRefusal(folderWith({ ".envrc": "x\n" }), [])).toBeNull();
  });

  test("started by plain `bun` beside a .env file, the CLI and the core refuse", async () => {
    const dir = folderWith(DOT_ENV);
    for (const argv of [
      [process.execPath, CLI, "--no-open"],
      [process.execPath, CLI, "status"],
      [process.execPath, MAIN],
    ]) {
      const { stderr, code } = await run(argv, dir);
      expect([argv.slice(1), code, stderr.trim()]).toEqual([argv.slice(1), 1, ENV_FILE_REFUSAL]);
    }
    // `bun index.ts --no-env-file`: too late, the file was read before the script ran.
    const late = await run([process.execPath, CLI, "status", "--no-env-file"], dir);
    expect(late.stderr.trim()).toBe(ENV_FILE_REFUSAL);
  });

  test("with the flag, from the shebang or by hand, it starts and the file is not read", async () => {
    const dir = folderWith(DOT_ENV);
    const byHand = await run([process.execPath, "--no-env-file", CLI, "status"], dir);
    expect(byHand.stdout.trim()).toBe("Vataha is not running on port 4839.");
    expect(byHand.stderr).toBe("");
    if (process.platform !== "win32") {
      // The shebang itself: run the file as a program, as an installed `vataha` is.
      const shebang = await run([CLI, "status"], dir);
      expect(shebang.stdout.trim()).toBe("Vataha is not running on port 4839.");
      expect(shebang.stderr).toBe("");
    }
  });
});

describe("bunfig.toml", () => {
  // Windows (cmd-shim, Bun's own shim, /dev/null) is proved by its own CI job.
  test.skipIf(process.platform === "win32")(
    "run as a program, the CLI runs no preload from the folder it starts in",
    async () => {
      const dir = folderWith({
        "bunfig.toml": 'preload = ["./preload.ts"]\n',
        "preload.ts": 'require("node:fs").writeFileSync("preloaded", "");\n',
      });
      const { stdout, stderr } = await run([CLI, "status"], dir);
      expect(stdout.trim()).toBe("Vataha is not running on port 4839.");
      expect(stderr).toBe("");
      expect(existsSync(join(dir, "preloaded"))).toBe(false);
    },
  );
});
