import { afterAll, expect, test } from "bun:test";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../testing";
import { bunLine } from "../workspaces/test-repo";
import { isProcessRunning } from "./process";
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

test("no shell on the command's PATH is an error that says so", async () => {
  // A PATH holding only an empty folder (and on Windows no ComSpec): no shell is guessed.
  const env = { PATH: cwd };
  expect(
    runShellCommand("echo hi", { cwd, timeoutMs: 10_000, tailBytes: 1024, env }),
  ).rejects.toThrow("No shell to run the command");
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

/** The pid a test command printed on a line of its own after `pid=`. */
const printedPid = (output: string) => Number(/pid=(\d+)/.exec(output)?.[1] ?? 0);

test("a command that exits 0 while a child still holds its output is exit 0, on time", async () => {
  const started = Date.now();
  const result = await run(
    bunLine(
      "const c = Bun.spawn([process.execPath, '-e', 'Bun.sleepSync(20000)'], { stdout: 'inherit', stderr: 'inherit' }); console.log('pid=' + c.pid); process.exit(0)",
    ),
  );
  expect(result).toMatchObject({ exitCode: 0, timedOut: false, aborted: false });
  expect(result.outputTail).toContain("pid=");
  expect(Date.now() - started).toBeLessThan(5_000);
  // The leftover child of the command's own process group is stopped too. Windows has no
  // process group to signal once the shell exited, so there it runs out on its own.
  if (process.platform === "win32") return;
  const pid = printedPid(result.outputTail);
  const deadline = Date.now() + 3_000;
  while (isProcessRunning(pid) && Date.now() < deadline) await Bun.sleep(20);
  expect(isProcessRunning(pid)).toBe(false);
});

test("the call returns on time even when a descendant left the process group", async () => {
  const started = Date.now();
  // `detached` makes the helper lead a group of its own, out of reach of the group kill; it
  // keeps the output open for 6 seconds and then ends by itself.
  const result = await run(
    bunLine(
      "Bun.spawn([process.execPath, '-e', 'Bun.sleepSync(6000)'], { stdout: 'inherit', stderr: 'inherit', detached: true }); Bun.sleepSync(30000)",
    ),
    { timeoutMs: 500 },
  );
  expect(result).toMatchObject({ exitCode: null, timedOut: true });
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("a command still running when the core exits is killed outright", async () => {
  // A command that ignores SIGTERM, inside a helper "core" that aborts it and exits at once,
  // as the core does on shutdown. The grace period never comes, so only the exit hook can
  // stop the command.
  const line = bunLine(
    "process.on('SIGTERM', () => {}); console.log('pid=' + process.pid); setTimeout(() => {}, 15000)",
  );
  const script = join(cwd, "core.ts");
  writeFileSync(
    script,
    [
      `import { runShellCommand } from ${JSON.stringify(join(import.meta.dir, "shell.ts"))};`,
      "const controller = new AbortController();",
      "let seen = '';",
      `void runShellCommand(${JSON.stringify(line)}, { cwd: ${JSON.stringify(cwd)}, timeoutMs: 600000, tailBytes: 1024, signal: controller.signal, onOutput: (t) => { seen += t; process.stdout.write(t); } });`,
      "while (!seen.includes('pid=')) await Bun.sleep(20);",
      "controller.abort();",
      "process.exit(0);",
    ].join("\n"),
  );
  const core = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "inherit" });
  const output = await new Response(core.stdout).text();
  await core.exited;
  const pid = printedPid(output);
  expect(pid).toBeGreaterThan(0);
  const deadline = Date.now() + 3_000;
  while (isProcessRunning(pid) && Date.now() < deadline) await Bun.sleep(20);
  expect(isProcessRunning(pid)).toBe(false);
});
