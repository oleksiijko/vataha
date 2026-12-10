// The one place a user-typed command line runs: a project's setup and check commands
// (docs/ARCHITECTURE.md, sections 7 and 18). Every other program is spawned from an argv
// array, never through a shell.

import { join } from "node:path";

const IS_WINDOWS = process.platform === "win32";
const KILL_GRACE_MS = 3_000;

export interface ShellResult {
  /** null when the command was killed. */
  exitCode: number | null;
  /** The last `tailBytes` of stdout and stderr, interleaved as they arrived. */
  outputTail: string;
  timedOut: boolean;
  /** Stopped through the signal (the user stopped the task). */
  aborted: boolean;
}

export interface ShellOptions {
  cwd: string;
  timeoutMs: number;
  tailBytes: number;
  /** Defaults to the core's environment. */
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** Every chunk of output as it arrives (stdout and stderr). */
  onOutput?: (text: string) => void;
}

/**
 * `sh -c <line>` on macOS and Linux, `cmd.exe /d /s /c "<line>"` on Windows. The line is one
 * argument the user wrote in the project settings: callers must never build it from agent or
 * room text.
 */
function shellArgv(commandLine: string): string[] {
  if (IS_WINDOWS) {
    const cmd = process.env.ComSpec || Bun.which("cmd.exe") || "cmd.exe";
    // With verbatim arguments, /s strips exactly the outer quotes and cmd runs the rest as typed.
    return [cmd, "/d", "/s", "/c", `"${commandLine}"`];
  }
  return [Bun.which("sh") ?? "/bin/sh", "-c", commandLine];
}

/**
 * Kills everything the command started: its process group on POSIX (it runs detached, as a
 * group leader), its process tree through taskkill on Windows.
 */
function killTree(pid: number, force: boolean) {
  if (IS_WINDOWS) {
    const taskkill =
      Bun.which("taskkill") ??
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    try {
      Bun.spawn([taskkill, "/pid", String(pid), "/T", "/F"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    } catch (error) {
      console.error(`[shell] could not run taskkill for ${pid}:`, error);
    }
    return;
  }
  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    // ESRCH: every process of the group has already exited, which is what we want.
  }
}

/** Runs a user-typed command line; a timeout or an abort stops its whole process tree. */
export async function runShellCommand(
  commandLine: string,
  options: ShellOptions,
): Promise<ShellResult> {
  const proc = Bun.spawn(shellArgv(commandLine), {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: !IS_WINDOWS,
    windowsHide: true,
    windowsVerbatimArguments: true,
  });

  let timedOut = false;
  let aborted = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    killTree(proc.pid, IS_WINDOWS);
    // Cleared once the process and its pipes are done, so it only fires at a tree that is
    // still holding on.
    graceTimer = setTimeout(() => killTree(proc.pid, true), KILL_GRACE_MS);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  const onAbort = () => {
    aborted = true;
    stop();
  };
  if (options.signal?.aborted) onAbort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  // Keep a little more than the tail while reading, so a long run never grows memory.
  const keep = options.tailBytes * 2;
  const chunks: Uint8Array[] = [];
  let kept = 0;
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      chunks.push(chunk);
      kept += chunk.byteLength;
      while (chunks.length > 1 && kept - (chunks[0]?.byteLength ?? 0) >= keep) {
        kept -= chunks.shift()?.byteLength ?? 0;
      }
      if (options.onOutput) options.onOutput(decoder.decode(chunk, { stream: true }));
    }
  };

  try {
    const [, , exitCode] = await Promise.all([
      collect(proc.stdout),
      collect(proc.stderr),
      proc.exited,
    ]);
    const all = Buffer.concat(chunks);
    const outputTail = all
      .subarray(Math.max(0, all.byteLength - options.tailBytes))
      .toString("utf8");
    const killed = timedOut || aborted || proc.signalCode !== null;
    return { exitCode: killed ? null : exitCode, outputTail, timedOut, aborted };
  } finally {
    clearTimeout(timer);
    clearTimeout(graceTimer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
