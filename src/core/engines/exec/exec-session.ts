// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Autonomy, ExecAdapterId, Usage } from "@shared/contracts";
import {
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
import { EXEC_ADAPTERS } from "./adapters";
import { argvPromptProblem } from "./common";
import type { ExecAdapter, ExecEvent, McpForTurn } from "./types";

const TAIL_CHARS = 4_000;

export interface ExecSessionOptions {
  label: string;
  launch: {
    command: string;
    args: string[];
    env?: Record<string, string> | undefined;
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
    const env = { ...process.env, ...options.launch.env };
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
    if (options.mcpServers.length > 0) {
      if (adapter.prepareMcp) {
        mcpDir = mkdtempSync(join(tmpdir(), "vataha-exec-"));
        mcp = adapter.prepareMcp(options.mcpServers, mcpDir);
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
      ...options.mcpServers.flatMap((spec) =>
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
    };
  }

  get alive(): boolean {
    return !this.closed;
  }

  async prompt(texts: string[]): Promise<TurnResult> {
    if (this.closed) throw new Error("The engine session is closed");
    if (this.proc) throw new Error("A turn is already running");
    this.cancelled = false;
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
    const argv = [this.binary, ...this.options.launch.args, ...turn.args];
    if (turn.stdin === null) {
      const problem = argvPromptProblem(argv, prompt);
      if (problem) throw new Error(problem);
    }

    let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      proc = Bun.spawn(argv, {
        cwd: this.options.cwd,
        env: { ...process.env, ...this.options.launch.env, ...this.mcp.env, ...turn.env },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        // Stopped as a tree: the CLI's tools and helpers go with it.
        detached: OWN_PROCESS_GROUP,
      });
    } catch (error) {
      throw new Error(`Could not start ${this.options.launch.command}: ${messageOf(error)}`);
    }
    this.proc = proc;
    const forget = stopOnCoreExit(proc.pid);
    try {
      return await this.runTurn(proc, turn.stdin);
    } finally {
      forget();
      this.proc = null;
    }
  }

  private async runTurn(
    proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    stdin: string | null,
  ): Promise<TurnResult> {
    try {
      if (stdin !== null) proc.stdin.write(stdin);
      await proc.stdin.end();
    } catch (error) {
      // The CLI closed its input early; its exit and output say why.
      console.error("[engines] writing the prompt failed:", messageOf(error));
    }
    const stderr = readTail(proc.stderr);
    let usage: Usage | null = null;
    // Assigned in `apply`; the cast keeps TypeScript from narrowing it to null.
    let done = null as Extract<ExecEvent, { type: "done" }> | null;
    let lastError: string | null = null;
    let textSeen = false;
    let plainTail = "";
    let line = 0;

    const apply = (event: ExecEvent) => {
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
    try {
      for await (const chunk of proc.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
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
    this.flush();
    const code = await proc.exited;
    const finished = done;

    if (this.cancelled) return { stopReason: "cancelled", usage };
    if (finished?.ok) return { stopReason: "end_turn", usage };
    if (finished && !finished.ok) {
      // A session the CLI never created cannot be resumed.
      throw new Error(this.scrub(finished.message));
    }
    if (code === 0) return { stopReason: "end_turn", usage };
    const detail = lastError ?? lastLines(await stderr) ?? lastLines(plainTail);
    const how = proc.signalCode ? `was stopped by ${proc.signalCode}` : `exited with code ${code}`;
    throw new Error(this.scrub(`${this.options.label} ${how}${detail ? `: ${detail}` : ""}`));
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

async function readTail(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let tail = "";
  try {
    for await (const chunk of stream) {
      tail = (tail + decoder.decode(chunk, { stream: true })).slice(-TAIL_CHARS);
    }
  } catch (error) {
    console.error("[engines] reading engine stderr failed:", messageOf(error));
  }
  return tail;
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
