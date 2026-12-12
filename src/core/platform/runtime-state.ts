import { linkSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type RuntimeState, runtimeStateSchema } from "@shared/install";
import { isProcessAlive } from "./process";

export function runtimePaths(dataDir: string) {
  return { state: join(dataDir, "runtime.json"), log: join(dataDir, "vataha.log") };
}

export function readRuntimeState(dataDir: string): RuntimeState | null {
  try {
    return runtimeStateSchema.parse(JSON.parse(readFileSync(runtimePaths(dataDir).state, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new Error(
      `Cannot read ${runtimePaths(dataDir).state}. Check or remove this file after stopping Vataha.`,
      { cause: error },
    );
  }
}

export function removeRuntimeState(dataDir: string, instanceId: string): void {
  if (readRuntimeState(dataDir)?.instanceId === instanceId) unlinkSync(runtimePaths(dataDir).state);
}

/** Exclusive creation also serializes starts on different ports sharing one data directory. */
export function claimRuntimeState(dataDir: string, state: RuntimeState): void {
  const parsed = runtimeStateSchema.parse(state);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const previous = readRuntimeState(dataDir);
  if (previous) {
    const reclaim = join(dataDir, "runtime-reclaim.lock");
    try {
      writeFileSync(reclaim, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      throw new Error(
        `Another start is recovering ${runtimePaths(dataDir).state}. Retry; if it crashed, remove ${reclaim} after checking no start is in progress.`,
        { cause: error },
      );
    }
    try {
      // Re-read under the recovery lock: another starter may have replaced the dead owner.
      const current = readRuntimeState(dataDir);
      if (current && isProcessAlive(current.pid)) {
        throw new Error(
          `Vataha is already starting or running (pid ${current.pid}, port ${current.port}). Try vataha status.`,
        );
      }
      if (current) removeRuntimeState(dataDir, current.instanceId);
    } finally {
      rmSync(reclaim, { force: true });
    }
  }
  const temporary = join(dataDir, `runtime.${parsed.instanceId}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(parsed), { flag: "wx", mode: 0o600 });
    // Publish complete JSON without replacing another start's record.
    linkSync(temporary, runtimePaths(dataDir).state);
  } finally {
    rmSync(temporary, { force: true });
  }
}
