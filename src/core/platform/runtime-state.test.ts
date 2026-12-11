import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../testing";
import {
  claimRuntimeState,
  readRuntimeState,
  removeRuntimeState,
  runtimePaths,
} from "./runtime-state";

const dirs: string[] = [];
function directory() {
  const dir = makeTempDir("vataha-runtime-");
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("PID and port record is scoped to the data folder, validated and owned by its instance", () => {
  const dir = directory();
  expect(runtimePaths(dir)).toEqual({
    state: join(dir, "runtime.json"),
    log: join(dir, "vataha.log"),
  });
  expect(readRuntimeState(dir)).toBeNull();
  const state = { pid: process.pid, port: 4859, instanceId: randomUUID() };
  claimRuntimeState(dir, state);
  expect(readRuntimeState(dir)).toEqual(state);
  expect(() => claimRuntimeState(dir, { ...state, instanceId: randomUUID() })).toThrow(
    "already starting",
  );
  removeRuntimeState(dir, randomUUID());
  expect(readRuntimeState(dir)).toEqual(state);
  removeRuntimeState(dir, state.instanceId);
  expect(readRuntimeState(dir)).toBeNull();
});

test("malformed records and invalid ports fail closed, without deleting evidence", () => {
  const dir = directory();
  expect(() => claimRuntimeState(dir, { pid: -1, port: 0, instanceId: randomUUID() })).toThrow();
  expect(readRuntimeState(dir)).toBeNull();
  writeFileSync(runtimePaths(dir).state, '{"pid":123,"port":99999}');
  expect(() => readRuntimeState(dir)).toThrow("Cannot read");
  expect(() =>
    claimRuntimeState(dir, { pid: process.pid, port: 4859, instanceId: randomUUID() }),
  ).toThrow("Cannot read");
});

test("a dead owner's record can be replaced and its cleanup cannot remove the new owner", async () => {
  const dir = directory();
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", "process.exit(0)"], {
    cwd: dir,
    stdout: "ignore",
    stderr: "ignore",
  });
  await child.exited;
  const previous = { pid: child.pid, port: 4859, instanceId: randomUUID() };
  writeFileSync(runtimePaths(dir).state, JSON.stringify(previous));
  const next = { pid: process.pid, port: 4860, instanceId: randomUUID() };
  claimRuntimeState(dir, next);
  removeRuntimeState(dir, previous.instanceId);
  expect(readRuntimeState(dir)).toEqual(next);
});
