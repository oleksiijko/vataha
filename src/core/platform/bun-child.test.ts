import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, untrustedFolder } from "../testing";
import { bunChildArgs, EMPTY_BUN_CONFIG } from "./bun-child";

const dataDir = makeTempDir();
const folders = [dataDir];
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

test("names an empty config in the data folder, and writes it again when it is missing", () => {
  const config = join(dataDir, EMPTY_BUN_CONFIG);
  expect(bunChildArgs(dataDir)).toEqual(["--no-env-file", `--config=${config}`]);
  expect(readFileSync(config, "utf8")).toBe("");
  rmSync(config);
  bunChildArgs(dataDir);
  expect(existsSync(config)).toBe(true);
});

test("a Bun given these arguments reads neither the folder's .env nor its bunfig.toml", async () => {
  const { dir, marker } = untrustedFolder();
  folders.push(dir);
  const bun = (args: string[]) =>
    Bun.spawn(
      [process.execPath, ...args, "-e", "console.log(process.env.VATAHA_TEST_DOTENV ?? 'unset')"],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
  // The folder does reach a plain Bun: the fixture is live.
  const plain = bun([]);
  expect((await new Response(plain.stdout).text()).trim()).not.toBe("unset");
  expect(await plain.exited).toBe(0);
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);

  const guarded = bun(bunChildArgs(dataDir));
  expect((await new Response(guarded.stdout).text()).trim()).toBe("unset");
  expect(await guarded.exited).toBe(0);
  expect(existsSync(marker)).toBe(false);
});

test("a config missing when Bun starts stops Bun instead of reading the folder's", async () => {
  const { dir, marker } = untrustedFolder();
  folders.push(dir);
  const args = bunChildArgs(dataDir);
  rmSync(join(dataDir, EMPTY_BUN_CONFIG));
  const proc = Bun.spawn([process.execPath, ...args, "-e", "1"], {
    cwd: dir,
    stdout: "ignore",
    stderr: "pipe",
  });
  expect(await proc.exited).not.toBe(0);
  expect(await new Response(proc.stderr).text()).toContain(EMPTY_BUN_CONFIG);
  expect(existsSync(marker)).toBe(false);
});
