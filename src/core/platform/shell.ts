// The one place a user-typed command line runs: a project's setup and check commands
// (docs/ARCHITECTURE.md, sections 7 and 18). Every other program is spawned from an argv
// array, never through a shell.

import { OWN_PROCESS_GROUP, resolveExecutable, stopOnCoreExit, stopProcessTree } from "./process";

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
    const cmd = process.env.ComSpec || resolveExecutable("cmd.exe") || "cmd.exe";
    // With verbatim arguments, /s strips exactly the outer quotes and cmd runs the rest as typed.
    return [cmd, "/d", "/s", "/c", `"${commandLine}"`];
  }
  return [resolveExecutable("sh") ?? "/bin/sh", "-c", commandLine];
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
    detached: OWN_PROCESS_GROUP,
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  const forget = stopOnCoreExit(proc.pid);

  let timedOut = false;
  let aborted = false;
  let stopping = false;
  // Stops the whole tree; on POSIX also the helpers that outlive the shell and hold its pipes.
  const stop = () => {
    if (stopping) return;
    stopping = true;
    stopProcessTree(proc, KILL_GRACE_MS).catch((error: unknown) =>
      console.error(`[shell] could not stop process ${proc.pid}:`, error),
    );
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
    forget();
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
