// The one place a user-typed command line runs: a project's setup and check commands
// (docs/ARCHITECTURE.md, sections 7 and 18). Every other program is spawned from an argv
// array, never through a shell.

import { OWN_PROCESS_GROUP, resolveExecutable, stopOnCoreExit, stopProcessTree } from "./process";

const IS_WINDOWS = process.platform === "win32";
const KILL_GRACE_MS = 3_000;
/** How long output is still read once the command exited. */
const OUTPUT_AFTER_EXIT_MS = 1_000;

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
 * `sh -c <line>` on macOS and Linux, `cmd.exe /d /s /c "<line>"` on Windows, the shell found
 * on the command's own PATH. The line is one argument the user wrote in the project settings:
 * callers must never build it from agent or room text.
 */
function shellArgv(commandLine: string, env: Record<string, string | undefined>): string[] {
  const shell = IS_WINDOWS
    ? env.ComSpec || env.COMSPEC || resolveExecutable("cmd.exe", env)
    : resolveExecutable("sh", env);
  if (!shell) {
    throw new Error(
      `No shell to run the command: ${IS_WINDOWS ? "cmd.exe" : "sh"} is not on the PATH Vataha was started with.`,
    );
  }
  // With verbatim arguments, /s strips exactly the outer quotes and cmd runs the rest as typed.
  return IS_WINDOWS ? [shell, "/d", "/s", "/c", `"${commandLine}"`] : [shell, "-c", commandLine];
}

/**
 * Runs a user-typed command line; a timeout or an abort stops its whole process tree. The
 * call returns within the time limit plus the kill grace period plus one second, whatever
 * the command leaves running.
 */
export async function runShellCommand(
  commandLine: string,
  options: ShellOptions,
): Promise<ShellResult> {
  const env = options.env ?? process.env;
  const proc = Bun.spawn(shellArgv(commandLine, env), {
    cwd: options.cwd,
    env,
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
  const readers = [proc.stdout.getReader(), proc.stderr.getReader()];
  const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      chunks.push(value);
      kept += value.byteLength;
      while (chunks.length > 1 && kept - (chunks[0]?.byteLength ?? 0) >= keep) {
        kept -= chunks.shift()?.byteLength ?? 0;
      }
      if (options.onOutput) options.onOutput(decoder.decode(value, { stream: true }));
    }
  };
  const output = Promise.all(readers.map(drain)).then(
    () => true,
    () => true,
  );

  try {
    // The result is the shell's exit, not the pipes closing: a child it left behind can hold
    // them open. A timeout or an abort stops the tree, so the exit comes within the time
    // limit plus the grace period.
    const exitCode = await proc.exited;
    const closed = await Promise.race([output, Bun.sleep(OUTPUT_AFTER_EXIT_MS).then(() => false)]);
    if (!closed) {
      // Something still holds the output. A leftover in the command's own process group is
      // stopped; a descendant that left the group (setsid, a detached child) cannot be
      // stopped portably, so reading simply ends here and the call returns on time.
      for (const reader of readers) reader.cancel().catch(() => {});
      if (!stopping) {
        stopping = true;
        stopProcessTree(proc, 0).catch((error: unknown) =>
          console.error(`[shell] could not stop what process ${proc.pid} left behind:`, error),
        );
      }
    }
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
