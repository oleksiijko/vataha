// Starting and stopping child processes on macOS, Linux and Windows. Everything in the core
// that stops a child or resolves a command goes through here; nothing else sends a signal.
import { constants } from "node:os";

const IS_WINDOWS = process.platform === "win32";

/**
 * Pass as `detached` when spawning a child whose descendants must stop with it: on macOS and
 * Linux the child then leads its own process group (Windows stops trees by pid instead).
 */
export const OWN_PROCESS_GROUP = !IS_WINDOWS;

/** The absolute path of a command, as the OS would find it (`.exe`/`.cmd` on Windows), or null. */
export function resolveExecutable(
  command: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  // A copied Windows environment keeps the variable's own casing.
  const PATH = env.PATH ?? env.Path;
  return Bun.which(command, PATH === undefined ? {} : { PATH });
}

interface ChildProcess {
  readonly pid: number;
  readonly exited: Promise<number>;
  kill(signal?: NodeJS.Signals | number): void;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: the group is already empty, which is the goal.
  }
}

function taskkillArgv(pid: number): string[] {
  return [resolveExecutable("taskkill") ?? "taskkill", "/pid", String(pid), "/T", "/F"];
}

/**
 * Stops a child and its descendants and resolves once the child has exited. macOS and Linux:
 * SIGTERM to its process group (it must have been spawned with OWN_PROCESS_GROUP), SIGKILL
 * after `graceMs`, and SIGKILL again for helpers that outlived it. Windows: `taskkill /T /F`.
 */
export async function stopProcessTree(proc: ChildProcess, graceMs = 2_000): Promise<void> {
  if (IS_WINDOWS) {
    const taskkill = Bun.spawn(taskkillArgv(proc.pid), { stdout: "ignore", stderr: "ignore" });
    await taskkill.exited;
    // taskkill fails for a child that already exited; stop it directly in case it did not.
    proc.kill();
    await proc.exited;
    return;
  }
  signalGroup(proc.pid, "SIGTERM");
  const timer = setTimeout(() => signalGroup(proc.pid, "SIGKILL"), graceMs);
  await proc.exited;
  clearTimeout(timer);
  signalGroup(proc.pid, "SIGKILL");
}

// ─── Stopping children when the core exits ───────────────────────────────────────────────

const tracked = new Set<number>();
let reaperInstalled = false;

function stopAllNow(): void {
  for (const pid of tracked) {
    if (IS_WINDOWS) Bun.spawnSync(taskkillArgv(pid), { stdout: "ignore", stderr: "ignore" });
    else signalGroup(pid, "SIGKILL");
  }
  tracked.clear();
}

/**
 * Stops the child's tree if the core exits or is interrupted while it runs. The core's own
 * signal handler stops sessions cleanly and exits; when there is none, exit the way the
 * default action would. Returns a function that forgets the child (call it once it exited).
 */
export function stopOnCoreExit(pid: number): () => void {
  tracked.add(pid);
  if (!reaperInstalled) {
    reaperInstalled = true;
    process.on("exit", stopAllNow);
    const signals: NodeJS.Signals[] = IS_WINDOWS
      ? ["SIGINT", "SIGBREAK"]
      : ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const signal of signals) {
      process.on(signal, () => {
        stopAllNow();
        if (process.listenerCount(signal) === 1)
          process.exit(128 + (constants.signals[signal] ?? 0));
      });
    }
  }
  return () => tracked.delete(pid);
}
