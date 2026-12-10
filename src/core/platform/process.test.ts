import { expect, test } from "bun:test";
import { basename } from "node:path";
import {
  isProcessRunning as isRunning,
  OWN_PROCESS_GROUP,
  resolveExecutable,
  stopProcessTree,
  treeStopFor,
} from "./process";

test("resolveExecutable finds commands the way the OS would", () => {
  expect(resolveExecutable(process.execPath)).toBe(process.execPath);
  expect(basename(resolveExecutable("bun") ?? "")).toStartWith("bun");
  expect(resolveExecutable("vataha-no-such-command")).toBeNull();
  expect(resolveExecutable("bun", { PATH: "" })).toBeNull();
});

test("treeStopFor never kills by a pid that may have been reused", () => {
  // Windows stops a tree by pid: only while the child is alive is that pid provably its own.
  expect(treeStopFor("win32", false)).toBe("taskkill");
  expect(treeStopFor("win32", true)).toBe("none");
  // A process group id is not reused while any member lives, so the group kill stays.
  expect(treeStopFor("darwin", true)).toBe("group");
  expect(treeStopFor("linux", true)).toBe("group");
  expect(treeStopFor("linux", false)).toBe("group");
});

test("stopProcessTree stops a child and what it started", async () => {
  const script = [
    'const helper = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"]);',
    "console.log(helper.pid);",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const proc = Bun.spawn([process.execPath, "-e", script], {
    stdout: "pipe",
    detached: OWN_PROCESS_GROUP,
  });
  const reader = proc.stdout.getReader();
  let output = "";
  while (!output.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    output += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const helper = Number(output.trim());
  expect(isRunning(helper)).toBe(true);

  await stopProcessTree(proc, 500);
  expect(proc.exitCode !== null || proc.signalCode !== null).toBe(true);
  const deadline = Date.now() + 5_000;
  while (isRunning(helper) && Date.now() < deadline) await Bun.sleep(20);
  expect(isRunning(helper)).toBe(false);
}, 15_000);
