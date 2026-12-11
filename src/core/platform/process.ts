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
  /** Null while the child runs (or, for signalCode, unless a signal ended it). */
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | number | null;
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
 * How a child's tree is stopped. A process group id is not reused while any member of the
 * group lives, so the group is signalled even after the child exited. Windows stops a tree by
 * pid, and a pid is provably the child's only while the child runs (its handle keeps the pid):
 * once it exited the pid may belong to another process, so nothing is stopped.
 */
export function treeStopFor(
  platform: NodeJS.Platform,
  exited: boolean,
): "group" | "taskkill" | "none" {
  if (platform !== "win32") return "group";
  return exited ? "none" : "taskkill";
}

const hasExited = (proc: ChildProcess) => proc.exitCode !== null || proc.signalCode !== null;

/**
 * Stops a child and its descendants and resolves once the child has exited. macOS and Linux:
 * SIGTERM to its process group (it must have been spawned with OWN_PROCESS_GROUP), SIGKILL
 * after `graceMs`, and SIGKILL again for helpers that outlived it. Windows: `taskkill /T /F`
 * while the child runs; what it left behind after its exit is not stopped (`treeStopFor`).
 */
export async function stopProcessTree(proc: ChildProcess, graceMs = 2_000): Promise<void> {
  const how = treeStopFor(process.platform, hasExited(proc));
  if (how === "none") return;
  if (how === "taskkill") {
    const taskkill = Bun.spawn(taskkillArgv(proc.pid), { stdout: "ignore", stderr: "ignore" });
    await taskkill.exited;
    // In case taskkill failed: the child's own handle, which cannot reach another process.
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

/** How long a process's output is still read after it exited. */
const OUTPUT_AFTER_EXIT_MS = 1_000;

/**
 * The exit code of `proc`, once it exited and `reading` (its output, read to the end) has
 * finished, or after OUTPUT_AFTER_EXIT_MS more if it has not: the result is the exit, not the
 * pipes closing, since a child it left behind can hold them open. Then reading is cancelled and
 * what is left in the process's group is stopped, unless the caller is already stopping it. A
 * descendant that left the group (setsid, a detached child), or any leftover on Windows once the
 * process exited, cannot be stopped portably; the call still returns on time.
 */
export async function exitThenDrain(
  proc: ChildProcess,
  readers: ReadableStreamDefaultReader<Uint8Array>[],
  reading: Promise<unknown>,
  stopping: () => boolean,
): Promise<number> {
  const exitCode = await proc.exited;
  const closed = await Promise.race([
    reading.then(
      () => true,
      () => true,
    ),
    Bun.sleep(OUTPUT_AFTER_EXIT_MS).then(() => false),
  ]);
  if (!closed) {
    for (const reader of readers) reader.cancel().catch(() => {});
    if (!stopping()) {
      stopProcessTree(proc, 0).catch((error: unknown) =>
        console.error(`[process] could not stop what process ${proc.pid} left behind:`, error),
      );
    }
  }
  return exitCode;
}

/** Runs a child with a deadline: its exit code and stdout, or null when it could not run in time. */
export async function runFor(
  argv: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number,
  converse?: (stdin: Bun.FileSink, stdout: ReadableStream<Uint8Array>) => Promise<string | null>,
): Promise<{ code: number; out: string } | null> {
  let proc: Bun.Subprocess<"pipe", "pipe", "ignore">;
  try {
    proc = Bun.spawn(argv, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env,
      detached: OWN_PROCESS_GROUP,
    });
  } catch {
    return null;
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stopProcessTree(proc, 0).catch((error: unknown) => {
      console.error(`[process] stopping \`${argv.join(" ")}\` failed:`, error);
    });
  }, timeoutMs);
  try {
    if (converse) {
      const out = await converse(proc.stdin, proc.stdout);
      await stopProcessTree(proc, 500);
      return out === null || timedOut ? null : { code: 0, out };
    }
    proc.stdin.end();
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return timedOut ? null : { code, out };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a process with this pid is still running (signal 0 sends nothing). */
export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The signals that ask a process to stop: Ctrl+C everywhere, closing the terminal, and
 * SIGTERM on macOS and Linux or Ctrl+Break on Windows (which has no SIGTERM).
 */
export const STOP_SIGNALS: readonly NodeJS.Signals[] = IS_WINDOWS
  ? ["SIGINT", "SIGBREAK", "SIGHUP"]
  : ["SIGINT", "SIGTERM", "SIGHUP"];

/** Calls `handler` when the core is asked to stop by any of STOP_SIGNALS. */
export function onStopSignal(handler: (signal: NodeJS.Signals) => void): void {
  for (const signal of STOP_SIGNALS) process.on(signal, () => handler(signal));
}

// ─── Stopping children when the core exits ───────────────────────────────────────────────

const tracked = new Set<ChildProcess>();
let reaperInstalled = false;

function stopAllNow(): void {
  for (const proc of tracked) {
    const how = treeStopFor(process.platform, hasExited(proc));
    if (how === "taskkill") {
      Bun.spawnSync(taskkillArgv(proc.pid), { stdout: "ignore", stderr: "ignore" });
    } else if (how === "group") {
      signalGroup(proc.pid, "SIGKILL");
    }
  }
  tracked.clear();
}

/**
 * Stops the child's tree if the core exits or is interrupted while it runs. The core's own
 * signal handler stops sessions cleanly and exits; when there is none, exit the way the
 * default action would. Returns a function that forgets the child (call it once it exited).
 */
export function stopOnCoreExit(proc: ChildProcess): () => void {
  tracked.add(proc);
  if (!reaperInstalled) {
    reaperInstalled = true;
    process.on("exit", stopAllNow);
    for (const signal of STOP_SIGNALS) {
      process.on(signal, () => {
        // Let a core's async shutdown record interruptions before its engines exit.
        // The exit hook still reaps them once shutdown finishes.
        if (process.listenerCount(signal) === 1) {
          stopAllNow();
          process.exit(128 + (constants.signals[signal] ?? 0));
        }
      });
    }
  }
  return () => tracked.delete(proc);
}

/** Abruptly stops only this process, for crash tests that must leave its children alive. */
export async function killProcess(proc: ChildProcess): Promise<void> {
  proc.kill("SIGKILL");
  await proc.exited;
}

/**
 * A test server or fake engine belongs to its launcher. Exit also runs stopOnCoreExit's
 * reaper, killing the engine process groups even when the launcher was killed outright.
 */
export function exitWithParent(parentPid = process.ppid): () => void {
  const check = () => {
    if (parentPid <= 1 || !isProcessRunning(parentPid)) process.exit(0);
  };
  check();
  const timer = setInterval(check, 250);
  timer.unref();
  return () => clearInterval(timer);
}

/** A liveness check only; a saved PID is never authority to stop a process. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}
