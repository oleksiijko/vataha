// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Autonomy, ExecAdapterId, Usage } from "@shared/contracts";
import { keyInHeader } from "../../mcp/builtin";
import {
  exitThenDrain,
  OWN_PROCESS_GROUP,
  resolveExecutable,
  stopOnCoreExit,
  stopProcessTree,
} from "../../platform/process";
import type { McpServerSpec } from "../../sessions/types";
import type { EngineEvent } from "../acp-session";
import { type CatalogModel, cliModel, EXEC_CATALOGS, effortFor, versionProblem } from "../catalog";
import { messageOf } from "../detect";
import type {
  EngineSession,
  EngineSessionHandlers,
  OpenedEngineSession,
  TurnResult,
} from "../engine-session";
import { engineEnvironment } from "../environment";
import { SessionLostError, TurnFailedError } from "../turn-failure";
import { EXEC_ADAPTERS } from "./adapters";
import { commandLineProblem, isCmdShim } from "./common";
import type { ExecAdapter, ExecEvent, McpForTurn } from "./types";

const TAIL_CHARS = 4_000;

export interface ExecSessionOptions {
  label: string;
  launch: {
    command: string;
    args: string[];
    env?: Record<string, string> | undefined;
    unsetEnv?: string[];
    adapter: ExecAdapterId;
  };
  /** The installed CLI's version, for model version floors; null when unknown. */
  version: string | null;
  /** What the engine offers, with each model's efforts. */
  models: CatalogModel[];
  cwd: string;
  mcpServers: McpServerSpec[];
  resumeId: string | null;
  model: string | null;
  /** The reasoning effort asked for. */
  mode: string | null;
  autonomy: Autonomy;
  /**
   * What goes before the script of every Bun Vataha starts in `cwd`, asked at each launch
   * (platform/bun-child.ts).
   */
  bunArgs: () => string[];
  handlers: EngineSessionHandlers;
  signal?: AbortSignal;
}

type Text = Extract<EngineEvent, { type: "text" }>;

/**
 * A session driven through an engine's command line: each turn is one CLI process whose
 * JSON-lines output becomes items, continued by the CLI's own session id. Nothing runs
 * between turns, and the CLI never asks for permission: "Ask first" runs it read-only.
 */
export class ExecSession implements EngineSession {
  private closed = false;
  private cancelled = false;
  private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  /** Text not yet handed on: small fragments are joined into one event. */
  private pending: Text | null = null;
  /** The session manager knows the current session id. */
  private announced: boolean;

  private constructor(
    private readonly options: ExecSessionOptions,
    private readonly adapter: ExecAdapter,
    private readonly binary: string,
    private readonly model: string,
    private readonly effort: string | null,
    private readonly mcp: McpForTurn,
    private readonly mcpDir: string | null,
    private sessionId: string | null,
    /** The session exists on the CLI's side, so the next turn resumes it. */
    private resumable: boolean,
    /** Values kept out of error text: MCP URLs, headers and environment. */
    private readonly secrets: string[],
  ) {
    this.announced = resumable;
  }

  static async open(options: ExecSessionOptions): Promise<OpenedEngineSession> {
    if (options.signal?.aborted) throw new Error("The session was stopped while it opened");
    const adapter = EXEC_ADAPTERS[options.launch.adapter];
    const catalog = EXEC_CATALOGS[adapter.id];
    const env = engineEnvironment(options.launch);
    const binary = resolveExecutable(options.launch.command, env);
    if (!binary) {
      throw new Error(
        `Cannot find the command "${options.launch.command}". Install it: ${catalog.installHint}`,
      );
    }
    const modelId =
      options.model ??
      (options.models.some((m) => m.id === catalog.defaultModel) || options.models.length === 0
        ? catalog.defaultModel
        : (options.models[0]?.id ?? catalog.defaultModel));
    const model = options.models.find((m) => m.id === modelId);
    const tooOld = versionProblem(options.label, catalog, model, options.version, binary);
    if (tooOld) throw new Error(tooOld);

    const notices: string[] = [];
    const { effort, dropped } = effortFor(catalog, model, options.mode);
    if (dropped && model) {
      notices.push(
        effort
          ? `${model.name} does not take the effort "${options.mode}"; it runs at "${effort}".`
          : `${model.name} has no effort setting; "${options.mode}" is ignored.`,
      );
    }

    let mcp: McpForTurn = { args: [], env: {}, files: [] };
    let mcpDir: string | null = null;
    // A CLI's arguments are visible to every user (`ps`): the key goes in a header.
    const specs = options.mcpServers.map(keyInHeader);
    if (specs.length > 0) {
      if (adapter.prepareMcp) {
        mcpDir = mkdtempSync(join(tmpdir(), "vataha-exec-"));
        const cmdShim = process.platform === "win32" && isCmdShim(binary);
        mcp = adapter.prepareMcp(specs, mcpDir, options.autonomy, cmdShim, options.bunArgs());
        if (mcp.problem) notices.push(mcp.problem);
      } else {
        notices.push(
          `${options.label} cannot use Vataha's tools (MCP) when it runs from its command line.`,
        );
      }
    }

    const sessionId = adapter.issuesSessionId
      ? (options.resumeId ?? randomUUID())
      : options.resumeId;
    const secrets = [
      ...[...options.mcpServers, ...specs].flatMap((spec) =>
        spec.transport === "http"
          ? [spec.url, ...Object.values(spec.headers ?? {})]
          : Object.values(spec.env ?? {}),
      ),
      ...Object.values(mcp.env),
    ].filter((secret) => secret.length >= 8);
    const session = new ExecSession(
      options,
      adapter,
      binary,
      cliModel(adapter.id, modelId, effort),
      effort,
      mcp,
      mcpDir,
      sessionId,
      options.resumeId !== null,
      secrets,
    );
    return {
      session,
      engineSessionId: options.resumeId,
      fresh: options.resumeId === null,
      notices,
      choices: null,
      // CLI flags request settings; these adapters do not report the negotiated values.
      effectiveModel: null,
      effectiveMode: null,
    };
  }

  get alive(): boolean {
    return !this.closed;
  }

  async prompt(texts: string[]): Promise<TurnResult> {
    if (this.closed) throw new Error("The engine session is closed");
    if (this.proc) throw new Error("A turn is already running");
    this.cancelled = false;
    const resumed = this.resumable;
    const prompt = texts.join("\n\n");
    const turn = this.adapter.buildTurn({
      prompt,
      model: this.model,
      effort: this.effort,
      autonomy: this.options.autonomy,
      sessionId: this.sessionId,
      resume: this.resumable,
      cwd: this.options.cwd,
      mcp: this.mcp,
    });
    // The fake CLIs run on the core's own Bun.
    const bun = this.options.launch.command === process.execPath ? this.options.bunArgs() : [];
    const argv = [this.binary, ...bun, ...this.options.launch.args, ...turn.args];
    const problem = commandLineProblem(argv, turn.stdin === null ? prompt : null);
    if (problem) throw new Error(problem);

    let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      proc = Bun.spawn(argv, {
        cwd: this.options.cwd,
        env: engineEnvironment({
          ...this.options.launch,
          env: { ...this.options.launch.env, ...this.mcp.env, ...turn.env },
        }),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        // Stopped as a tree: the CLI's tools and helpers go with it.
        detached: OWN_PROCESS_GROUP,
      });
    } catch (error) {
      // Bun's reason can quote the arguments: never the message or a secret.
      const reason = messageOf(error).split(prompt).join("<the message>");
      throw new Error(this.scrub(`Could not start ${this.options.launch.command}: ${reason}`));
    }
    this.proc = proc;
    const forget = stopOnCoreExit(proc);
    try {
      return await this.runTurn(proc, argv, prompt, turn.stdin, resumed);
    } finally {
      forget();
      this.proc = null;
    }
  }

  private async runTurn(
    proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    argv: string[],
    prompt: string,
    stdin: string | null,
    resumed: boolean,
  ): Promise<TurnResult> {
    // How the message went, for the error of a turn that ends without output.
    let delivery =
      stdin === null
        ? `the message (${Buffer.byteLength(prompt, "utf8")} bytes) went as an argument`
        : `the message went to its input: ${Buffer.byteLength(stdin, "utf8")} bytes`;
    try {
      if (stdin !== null) delivery += `, ${proc.stdin.write(stdin)} written`;
      await proc.stdin.end();
      delivery += stdin === null ? "" : ", input closed";
    } catch (error) {
      // The CLI closed its input early; its exit and output say why.
      delivery += `, writing it failed (${messageOf(error)})`;
      console.error("[engines] writing the prompt failed:", messageOf(error));
    }
    const outReader = proc.stdout.getReader();
    const errReader = proc.stderr.getReader();
    const stderr = readStderr(errReader);
    let events = 0;
    let usage: Usage | null = null;
    // Assigned in `apply`; the cast keeps TypeScript from narrowing it to null.
    let done = null as Extract<ExecEvent, { type: "done" }> | null;
    let lastError: string | null = null;
    let textSeen = false;
    let plainTail = "";
    let line = 0;

    const apply = (event: ExecEvent) => {
      // What a CLI prints after its terminal event is not part of the turn.
      if (done) return;
      events++;
      switch (event.type) {
        case "text":
          if (event.kind === "agent_message") textSeen = true;
          if (
            this.pending &&
            this.pending.kind === event.kind &&
            this.pending.messageId === event.messageId
          ) {
            this.pending = { ...this.pending, text: this.pending.text + event.text };
          } else {
            this.flush();
            this.pending = event;
          }
          return;
        case "tool":
        case "plan":
        case "notice":
          this.flush();
          this.options.handlers.onEvent(event);
          return;
        case "session":
          // Stored only once the CLI has created it: a turn that failed before then leaves
          // nothing to resume.
          this.resumable = true;
          if (event.id !== this.sessionId || !this.announced) {
            this.sessionId = event.id;
            this.announced = true;
            this.options.handlers.onSessionId(event.id);
          }
          return;
        case "usage":
          usage = event.usage;
          return;
        case "error":
          lastError = event.message;
          return;
        case "done":
          done = event;
          return;
      }
    };

    const decoder = new TextDecoder();
    let buffer = "";
    const handleLine = (raw: string) => {
      const text = raw.trim();
      if (text === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // CLIs print status lines between the JSON ones; keep the last few for errors.
        plainTail = `${plainTail}\n${text}`.slice(-TAIL_CHARS);
        return;
      }
      for (const event of this.adapter.mapEvent(parsed, { textSeen, line: line++ })) apply(event);
    };
    const stdout = (async () => {
      try {
        for (;;) {
          const { done: ended, value } = await outReader.read();
          if (ended) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const l of lines) handleLine(l);
          this.flush();
        }
        handleLine(buffer + decoder.decode());
      } catch (error) {
        // The pipe breaks only when the CLI is gone, which its exit reports.
        console.error("[engines] reading engine output failed:", messageOf(error));
      }
    })();
    // The turn ends with the CLI's exit: a helper it left holding its output is stopped.
    const code = await exitThenDrain(
      proc,
      [outReader, errReader],
      Promise.all([stdout, stderr]),
      () => this.cancelled,
    );
    await stdout;
    this.flush();
    const finished = done;

    if (this.cancelled) return { stopReason: "cancelled", usage };
    if (finished?.ok) return { stopReason: "end_turn", usage };
    // What a failed turn spent is still spent.
    const failed = (message: string) =>
      usage ? new TurnFailedError(message, usage) : new Error(message);
    if (finished && !finished.ok) {
      // A session the CLI never created cannot be resumed.
      throw new TurnFailedError(this.scrub(finished.message), usage, true);
    }
    // A CLI that printed nothing it understood did no work, even if it exited 0.
    if (code === 0 && events > 0) return { stopReason: "end_turn", usage };
    const { head, tail } = await stderr;
    const how = proc.signalCode ? `was stopped by ${proc.signalCode}` : `exited with code ${code}`;
    if (events === 0) {
      const ran = argv.map((arg) =>
        stdin === null && arg === prompt ? "<the message>" : JSON.stringify(arg),
      );
      const facts = [
        `${this.options.label} ${how} without printing anything Vataha understands.`,
        `It ran: ${ran.join(" ")}`,
        `In ${this.options.cwd}, ${delivery}.`,
        `Its error output began: ${firstLines(head) ?? "(nothing)"}`,
      ];
      const plain = firstLines(plainTail);
      if (plain) facts.push(`Its other output: ${plain}`);
      const message = this.scrub(facts.join("\n"));
      if (resumed) {
        // A CLI that cannot continue its session (its record is gone) fails every resume:
        // the next turn starts a new one.
        this.sessionId = this.adapter.issuesSessionId ? randomUUID() : null;
        this.resumable = false;
        this.announced = false;
        throw new SessionLostError(message);
      }
      throw new Error(message);
    }
    const detail = lastError ?? lastLines(tail) ?? lastLines(plainTail);
    throw failed(this.scrub(`${this.options.label} ${how}${detail ? `: ${detail}` : ""}`));
  }

  /** Hands the joined text on. */
  private flush(): void {
    if (!this.pending) return;
    const text = this.pending;
    this.pending = null;
    this.options.handlers.onEvent(text);
  }

  async cancel(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    this.cancelled = true;
    await stopProcessTree(proc);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.cancel();
    if (this.mcpDir) {
      try {
        rmSync(this.mcpDir, { recursive: true, force: true });
      } catch (error) {
        console.error("[engines] removing the MCP settings folder failed:", messageOf(error));
      }
    }
  }

  private scrub(text: string): string {
    return this.secrets.reduce((result, secret) => result.split(secret).join("[redacted]"), text);
  }
}

/** The start and the end of a CLI's error output. */
async function readStderr(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<{ head: string; tail: string }> {
  const decoder = new TextDecoder();
  let head = "";
  let tail = "";
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      const text = decoder.decode(chunk, { stream: true });
      if (head.length < TAIL_CHARS) head = (head + text).slice(0, TAIL_CHARS);
      tail = (tail + text).slice(-TAIL_CHARS);
    }
  } catch (error) {
    console.error("[engines] reading engine stderr failed:", messageOf(error));
  }
  return { head, tail };
}

/** The first lines of some output, kept short. */
function firstLines(text: string): string | null {
  const kept = text.trim().split(/\r?\n/).slice(0, 5).join("\n").slice(0, 1_000).trim();
  return kept === "" ? null : kept;
}

/** The last lines of a CLI's error output, without stack frames. */
function lastLines(text: string): string | null {
  const lines = text.trim().split(/\r?\n/);
  const kept = lines
    .filter((line) => !/^\s+at /.test(line))
    .slice(-5)
    .join("\n")
    .trim();
  return kept === "" ? null : kept;
}
