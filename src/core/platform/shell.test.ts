import { afterAll, expect, test } from "bun:test";
import { realpathSync, rmSync } from "node:fs";
import { makeTempDir } from "../testing";
import { bunLine } from "../workspaces/test-repo";
import { runShellCommand } from "./shell";

const cwd = makeTempDir();
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const run = (line: string, options: { timeoutMs?: number; tailBytes?: number } = {}) =>
  runShellCommand(line, { cwd, timeoutMs: 10_000, tailBytes: 1024, ...options });

test("captures output and the exit code in the given folder", async () => {
  const seen: string[] = [];
  const ok = await runShellCommand(
    bunLine("console.log(process.cwd()); console.error('to-stderr')"),
    { cwd, timeoutMs: 10_000, tailBytes: 1024, onOutput: (text) => seen.push(text) },
  );
  expect(ok).toMatchObject({ exitCode: 0, timedOut: false, aborted: false });
  expect(ok.outputTail).toContain(realpathSync(cwd));
  expect(ok.outputTail).toContain("to-stderr");
  expect(seen.join("")).toContain("to-stderr");
  expect(await run(bunLine("process.exit(3)"))).toMatchObject({ exitCode: 3, timedOut: false });
});

test("passes the environment it is given", async () => {
  const result = await runShellCommand(bunLine("console.log(process.env.VATAHA_TEST_VALUE)"), {
    cwd,
    timeoutMs: 10_000,
    tailBytes: 1024,
    env: { ...process.env, VATAHA_TEST_VALUE: "from-env" },
  });
  expect(result.outputTail).toContain("from-env");
});

test("keeps only the tail of long output", async () => {
  const result = await run(bunLine("for (let i = 1; i <= 2000; i++) console.log('line-' + i)"), {
    tailBytes: 64,
  });
  expect(result.outputTail.length).toBeLessThanOrEqual(64);
  expect(result.outputTail).toContain("line-2000");
  expect(result.outputTail).not.toContain("line-1\n");
});

test("a timeout kills the whole process tree, children included", async () => {
  const started = Date.now();
  // The child inherits the output pipes; if it survived, the read would wait 30 seconds.
  const result = await run(
    bunLine(
      "Bun.spawn([process.execPath, '-e', 'Bun.sleepSync(30000)'], { stdout: 'inherit', stderr: 'inherit' }); Bun.sleepSync(30000); console.log('never')",
    ),
    { timeoutMs: 500 },
  );
  expect(result).toMatchObject({ exitCode: null, timedOut: true, aborted: false });
  expect(result.outputTail).not.toContain("never");
  expect(Date.now() - started).toBeLessThan(6_000);
});

test("an abort stops the command", async () => {
  const controller = new AbortController();
  const options = { cwd, timeoutMs: 10_000, tailBytes: 1024 };
  const pending = runShellCommand(bunLine("Bun.sleepSync(30000)"), {
    ...options,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 200);
  expect(await pending).toMatchObject({ exitCode: null, aborted: true, timedOut: false });

  const already = new AbortController();
  already.abort();
  const skipped = await runShellCommand(bunLine("Bun.sleepSync(30000)"), {
    ...options,
    signal: already.signal,
  });
  expect(skipped).toMatchObject({ exitCode: null, aborted: true });
});
