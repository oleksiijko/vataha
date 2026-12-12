import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk/unstable";
import {
  type EngineChoice,
  type EngineDefinition,
  type ItemOfKind,
  type StopReason,
  type ToolContent,
  toolContentSchema,
  toolKindSchema,
  type Usage,
} from "@shared/contracts";
import { z } from "zod";
import pkg from "../../../package.json" with { type: "json" };
import { keyInHeader } from "../mcp/builtin";
import {
  OWN_PROCESS_GROUP,
  resolveExecutable,
  stopOnCoreExit,
  stopProcessTree,
} from "../platform/process";
import { isPackaged } from "../platform/resources";
import type { McpServerSpec } from "../sessions/types";
import { messageOf } from "./detect";
import type { EngineSession } from "./engine-session";
import { engineEnvironment } from "./environment";
import { TurnFailedError } from "./turn-failure";

/** Handshake requests (initialize, session/new, …) that take longer than this fail the turn. */
export const HANDSHAKE_TIMEOUT_MS = 90_000;
const STDERR_TAIL_CHARS = 4_000;

const CLI_ENTRY = join(import.meta.dir, "../../cli/index.ts");

/** Adapts Bun's possibly asynchronous pipe writes to the ACP transport. */
export function acpStdin(
  stdin: Pick<Bun.FileSink, "write" | "flush" | "end">,
): WritableStream<Uint8Array> {
  return new WritableStream<Uint8Array>({
    async write(chunk) {
      await stdin.write(chunk);
      await stdin.flush();
    },
    close() {
      return Promise.resolve(stdin.end()).then(() => undefined);
    },
  });
}

type ToolItem = ItemOfKind<"tool_call">;
type PlanEntry = ItemOfKind<"plan">["entries"][number];
type NoticeLevel = ItemOfKind<"notice">["level"];
export type PermissionOption = ItemOfKind<"permission">["options"][number];

/** A tool call as reported so far; an update carries only what changed. */
export interface ToolEvent {
  toolCallId: string;
  title?: string;
  toolKind?: ToolItem["toolKind"];
  status?: ToolItem["status"];
  input?: unknown;
  content?: ToolContent[];
  locations?: ToolItem["locations"];
}

export interface EngineChoices {
  models: EngineChoice[];
  modes: EngineChoice[];
}

/** What an ACP `session/update` means for the chat. */
export type EngineEvent =
  | {
      type: "text";
      kind: "agent_message" | "agent_thought";
      messageId: string | null;
      text: string;
    }
  | { type: "tool"; tool: ToolEvent }
  | { type: "plan"; entries: PlanEntry[] }
  | { type: "notice"; level: NoticeLevel; text: string }
  | { type: "choices"; choices: EngineChoices };

export interface PermissionRequest {
  tool: ToolEvent;
  options: PermissionOption[];
  /**
   * The tool's own name when the engine gives one apart from its display title: Claude Code
   * (claude-agent-acp 0.117.0) titles an MCP call "crew: propose_setup" and names it
   * `mcp__crew__propose_setup` in `_meta.claudeCode.toolName`.
   */
  toolName?: string;
}

const claudeToolMetaSchema = z.object({
  claudeCode: z.object({ toolName: z.string().min(1).max(200) }),
});

export interface AcpSessionHandlers {
  onEvent(event: EngineEvent): void;
  /** Resolves with the chosen option id, or null to answer "cancelled". */
  onPermission(request: PermissionRequest, signal: AbortSignal): Promise<string | null>;
  /** The child ended without `close` being called. */
  onExit(problem: string): void;
}

export interface AcpSessionOptions {
  launch: EngineDefinition["launch"];
  cwd: string;
  mcpServers: McpServerSpec[];
  /** The engine session to continue, or null for a new one. */
  resumeId: string | null;
  model: string | null;
  mode: string | null;
  /** Sent as `_meta` when the session is opened or continued (the engine's `toolsOff`). */
  meta?: Record<string, unknown>;
  /**
   * What goes before the script of every Bun Vataha starts in `cwd`, asked at each launch
   * (platform/bun-child.ts).
   */
  bunArgs: () => string[];
  handlers: AcpSessionHandlers;
  /** Aborting stops the child, which makes a handshake still in progress fail. */
  signal?: AbortSignal;
}

export interface OpenedSession {
  effectiveModel: string | null;
  effectiveMode: string | null;
  session: AcpSession;
  engineSessionId: string;
  /** True when this is a new engine session (nothing was continued). */
  fresh: boolean;
  /** Things the user should know, such as a model the engine does not offer. */
  notices: string[];
  choices: EngineChoices;
}

// ─── Mapping ─────────────────────────────────────────────────────────────────────────────

function textOf(block: acp.ContentBlock): string | null {
  if (block.type === "text") return block.text;
  if (block.type === "resource_link") return `[${block.title || block.name}](${block.uri})`;
  return null;
}

function toolContent(content: acp.ToolCallContent[] | null | undefined): ToolContent[] | undefined {
  if (!content) return undefined;
  return content.flatMap((c) => {
    // The schema mirrors ACP without `_meta`/`annotations`; zod drops those keys.
    const parsed = toolContentSchema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
}

export function toolEvent(call: acp.ToolCall | acp.ToolCallUpdate): ToolEvent {
  const tool: ToolEvent = { toolCallId: call.toolCallId };
  if (call.title != null) tool.title = call.title;
  if (call.kind != null) tool.toolKind = toolKindSchema.safeParse(call.kind).data ?? "other";
  if (call.status != null) tool.status = call.status;
  if (call.rawInput !== undefined) tool.input = call.rawInput;
  const content = toolContent(call.content);
  if (content) tool.content = content;
  if (call.locations) {
    tool.locations = call.locations.map((l) =>
      l.line == null ? { path: l.path } : { path: l.path, line: l.line },
    );
  }
  return tool;
}

function flattenSelect(options: acp.SessionConfigSelectOptions): acp.SessionConfigSelectOption[] {
  return options.flatMap((o) => ("group" in o ? o.options : [o]));
}

const choice = (id: string, name: string, description?: string | null): EngineChoice => ({
  id,
  name,
  description: description ?? null,
});

function selectOption(options: acp.SessionConfigOption[], category: string) {
  const option = options.find((o) => o.category === category);
  return option?.type === "select" ? option : null;
}

/** Older engines report models outside the ACP schema; the SDK passes the field through. */
const legacyModelsSchema = z.object({
  models: z
    .object({
      currentModelId: z.string(),
      availableModels: z.array(
        z.object({ modelId: z.string(), name: z.string(), description: z.string().nullish() }),
      ),
    })
    .nullish(),
});
type LegacyModels = NonNullable<z.infer<typeof legacyModelsSchema>["models"]>;

function readChoices(
  options: acp.SessionConfigOption[],
  modes: acp.SessionModeState | null | undefined,
  legacy: LegacyModels | null,
): EngineChoices {
  const model = selectOption(options, "model");
  const mode = selectOption(options, "mode");
  return {
    models: model
      ? flattenSelect(model.options).map((o) => choice(o.value, o.name, o.description))
      : (legacy?.availableModels.map((m) => choice(m.modelId, m.name, m.description)) ?? []),
    modes: mode
      ? flattenSelect(mode.options).map((o) => choice(o.value, o.name, o.description))
      : (modes?.availableModes.map((m) => choice(m.id, m.name, m.description)) ?? []),
  };
}

const noticeLevel = (severity: string): NoticeLevel =>
  severity === "warning" || severity === "error" ? severity : "info";

/**
 * Maps one update to chat events. User message chunks are the engine echoing (or, while
 * loading, replaying) prompts Vataha already shows. Commands, session info, context-window
 * usage, compaction, suggestions, cursors, subagents and session messages have no place in
 * the v0.1 chat and are dropped.
 */
export function engineEvents(update: acp.SessionUpdate): EngineEvent[] {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const text = textOf(update.content);
      if (text === null || text === "") return [];
      const kind =
        update.sessionUpdate === "agent_message_chunk" ? "agent_message" : "agent_thought";
      return [{ type: "text", kind, messageId: update.messageId ?? null, text }];
    }
    case "tool_call":
    case "tool_call_update":
      return [{ type: "tool", tool: toolEvent(update) }];
    case "plan":
      return [
        {
          type: "plan",
          entries: update.entries.map((e) => ({ content: e.content, status: e.status })),
        },
      ];
    case "plan_update": {
      const plan = update.plan;
      const entries =
        plan.type === "items"
          ? plan.entries.map((e) => ({ content: e.content, status: e.status }))
          : [{ content: plan.content, status: "in_progress" as const }];
      return [{ type: "plan", entries }];
    }
    case "plan_removed":
      return [{ type: "plan", entries: [] }];
    case "notice": {
      const text = update.description ? `${update.title}: ${update.description}` : update.title;
      return [{ type: "notice", level: noticeLevel(update.severity), text }];
    }
    case "config_option_update":
      return [{ type: "choices", choices: readChoices(update.configOptions, null, null) }];
    default:
      return [];
  }
}

function toUsage(usage: acp.Usage | null | undefined): Usage | null {
  if (!usage) return null;
  const result: Usage = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
  };
  if (usage.thoughtTokens != null) result.thoughtTokens = usage.thoughtTokens;
  if (usage.cachedReadTokens != null) result.cachedReadTokens = usage.cachedReadTokens;
  if (usage.cachedWriteTokens != null) result.cachedWriteTokens = usage.cachedWriteTokens;
  return result;
}

const pairs = (record: Record<string, string> | undefined) =>
  Object.entries(record ?? {}).map(([name, value]) => ({ name, value }));

/**
 * Engines without HTTP MCP support reach HTTP servers through the stdio shim, which the engine
 * starts in the task folder: `bunArgs` keep that folder's `.env` and `bunfig.toml` from it.
 */
export function acpMcpServers(
  specs: McpServerSpec[],
  http: boolean,
  bunArgs: string[],
): acp.McpServer[] {
  return specs.map((spec) => {
    if (spec.transport === "stdio") {
      return { name: spec.name, command: spec.command, args: spec.args, env: pairs(spec.env) };
    }
    if (http) return { type: "http", name: spec.name, url: spec.url, headers: pairs(spec.headers) };
    // The shim's arguments are visible to every user (`ps`): the key goes in a header.
    const shim = keyInHeader(spec);
    const env = shim.headers
      ? [{ name: "VATAHA_MCP_HEADERS", value: JSON.stringify(shim.headers) }]
      : [];
    return {
      name: spec.name,
      command: process.execPath,
      args: [...bunArgs, ...(isPackaged() ? [] : [CLI_ENTRY]), "mcp-shim", shim.url],
      env,
    };
  });
}

// ─── Session ─────────────────────────────────────────────────────────────────────────────

/** One engine child speaking ACP over stdio, holding one engine session. */
export class AcpSession implements EngineSession {
  private closing = false;
  private stopping: Promise<void> = Promise.resolve();
  private replaying = false;
  private engineSessionId: string | null = null;
  private configOptions: acp.SessionConfigOption[] = [];
  private stderrTail = "";
  private readonly exited: Promise<string>;
  /** Rejects with the exit problem once the child is gone; raced against every request. */
  private readonly gone: Promise<never>;
  private readonly conn: acp.ClientConnection;

  private constructor(
    private readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private readonly handlers: AcpSessionHandlers,
    /** MCP URLs, header and env values: kept out of error text, which reaches logs and the chat. */
    private readonly secrets: string[],
  ) {
    void this.drainStderr();
    const forget = stopOnCoreExit(proc);
    this.exited = proc.exited.then((code) => {
      forget();
      const how = proc.signalCode
        ? `was stopped by ${proc.signalCode}`
        : `exited with code ${code}`;
      const tail = this.scrub(this.stderrTail.trim().split(/\r?\n/).slice(-5).join("\n"));
      const problem = `The engine ${how}${tail ? `:\n${tail}` : ""}`;
      if (!this.closing) {
        // Helpers the engine left behind go with it.
        stopProcessTree(proc).catch((error: unknown) => {
          console.error("[engines] stopping what an engine left behind failed:", error);
        });
        try {
          handlers.onExit(problem);
        } catch (error) {
          console.error("[engines] the exit handler failed:", error);
        }
      }
      return problem;
    });
    this.gone = this.exited.then((problem) => Promise.reject(new Error(problem)));
    this.gone.catch(() => {});

    const app = acp
      .client({ name: "vataha" })
      .onNotification("session/update", ({ params }) => {
        if (this.replaying || params.sessionId !== this.engineSessionId) return;
        for (const event of engineEvents(params.update)) this.handlers.onEvent(event);
      })
      .onRequest("session/request_permission", async ({ params, signal }) => {
        const options = params.options.map((o) => ({ id: o.optionId, name: o.name, kind: o.kind }));
        const toolName = claudeToolMetaSchema.safeParse(params.toolCall._meta).data?.claudeCode
          .toolName;
        const optionId = await this.handlers.onPermission(
          { tool: toolEvent(params.toolCall), options, ...(toolName && { toolName }) },
          signal,
        );
        return {
          outcome: optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId },
        };
      });
    this.conn = app.connect(acp.ndJsonStream(acpStdin(proc.stdin), proc.stdout));
  }

  /** Starts the engine, runs the handshake and opens (or continues) its session. */
  static async open(options: AcpSessionOptions): Promise<OpenedSession> {
    const env = engineEnvironment(options.launch);
    const command = resolveExecutable(options.launch.command, env);
    if (!command) throw new Error(`Cannot find the command "${options.launch.command}"`);
    // The Claude Code adapter (and the fake engine) run on the core's own Bun.
    const args =
      options.launch.command === process.execPath
        ? [...options.bunArgs(), ...options.launch.args]
        : options.launch.args;
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      proc = Bun.spawn([command, ...args], {
        cwd: options.cwd,
        env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        // Stopped as a tree, so a CLI that starts helpers is stopped whole. Its own group also
        // keeps a terminal's Ctrl-C from reaching it; the core stops it instead.
        detached: OWN_PROCESS_GROUP,
      });
    } catch (error) {
      throw new Error(`Could not start ${options.launch.command}: ${messageOf(error)}`);
    }
    const secrets = options.mcpServers
      .flatMap((spec) =>
        spec.transport === "http"
          ? [spec.url, ...Object.values(spec.headers ?? {})]
          : Object.values(spec.env ?? {}),
      )
      .filter((secret) => secret.length >= 8);
    const session = new AcpSession(proc, options.handlers, secrets);
    const stop = () => void session.close();
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      return await session.handshake(options);
    } catch (error) {
      await session.close();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  }

  private async handshake(options: AcpSessionOptions): Promise<OpenedSession> {
    const init = await this.call(
      "initialize",
      this.conn.agent.request("initialize", {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "vataha", version: pkg.version },
      }),
    );
    if (init.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new Error(
        `The engine speaks ACP version ${init.protocolVersion}; Vataha speaks version ${acp.PROTOCOL_VERSION}`,
      );
    }
    const caps = init.agentCapabilities;
    const mcpServers = acpMcpServers(
      options.mcpServers,
      caps?.mcpCapabilities?.http === true,
      options.bunArgs(),
    );
    const meta = options.meta ? { _meta: options.meta } : {};
    const notices: string[] = [];

    let opened: acp.NewSessionResponse | null = null;
    if (options.resumeId) {
      if (caps?.loadSession) {
        this.engineSessionId = options.resumeId;
        this.replaying = true;
        try {
          const loaded = await this.call(
            "session/load",
            this.conn.agent.request("session/load", {
              sessionId: options.resumeId,
              cwd: options.cwd,
              mcpServers,
              ...meta,
            }),
          );
          opened = { ...loaded, sessionId: options.resumeId };
        } catch (error) {
          if (this.proc.exitCode !== null || this.proc.signalCode !== null) throw error;
          notices.push(
            `The engine could not continue its earlier session (${messageOf(error)}), so it started a new one.`,
          );
        } finally {
          this.replaying = false;
        }
      } else {
        notices.push("The engine cannot continue an earlier session, so it started a new one.");
      }
    }
    const fresh = opened === null;
    if (!opened) {
      this.engineSessionId = null;
      opened = await this.call(
        "session/new",
        this.conn.agent.request("session/new", { cwd: options.cwd, mcpServers, ...meta }),
      );
    }
    this.engineSessionId = opened.sessionId;
    this.configOptions = opened.configOptions ?? [];
    const legacy = legacyModelsSchema.safeParse(opened).data?.models ?? null;

    let choices = readChoices(this.configOptions, opened.modes, legacy);
    let effectiveModel =
      selectOption(this.configOptions, "model")?.currentValue ?? legacy?.currentModelId ?? null;
    let effectiveMode =
      selectOption(this.configOptions, "mode")?.currentValue ?? opened.modes?.currentModeId ?? null;
    if (options.model) {
      const refused = await this.apply("model", options.model, choices.models, legacy !== null);
      notices.push(...refused);
      effectiveModel =
        selectOption(this.configOptions, "model")?.currentValue ??
        (refused.length === 0 ? options.model : effectiveModel);
    }
    if (options.mode) {
      const refused = await this.apply("mode", options.mode, choices.modes, opened.modes != null);
      notices.push(...refused);
      effectiveMode =
        selectOption(this.configOptions, "mode")?.currentValue ??
        (refused.length === 0 ? options.mode : effectiveMode);
    }
    choices = readChoices(this.configOptions, opened.modes, legacy);
    return {
      session: this,
      engineSessionId: opened.sessionId,
      fresh,
      notices,
      choices,
      effectiveModel,
      effectiveMode,
    };
  }

  /**
   * Selects a model or mode through its config option, or through the older dedicated
   * method when the engine reports them the old way. Returns notices for the user.
   */
  private async apply(
    what: "model" | "mode",
    value: string,
    offered: EngineChoice[],
    viaLegacyMethod: boolean,
  ): Promise<string[]> {
    if (offered.length === 0) {
      return [`The engine does not let Vataha choose a ${what}, so "${value}" was not applied.`];
    }
    if (!offered.some((c) => c.id === value)) {
      const names = offered.map((c) => c.id).join(", ");
      return [
        `The engine does not offer the ${what} "${value}" (it offers ${names}); it uses its default.`,
      ];
    }
    const sessionId = this.requireSessionId();
    try {
      const option = selectOption(this.configOptions, what);
      if (option) {
        if (option.currentValue === value) return [];
        const result = await this.call(
          "session/set_config_option",
          this.conn.agent.request("session/set_config_option", {
            sessionId,
            configId: option.id,
            value,
          }),
        );
        this.configOptions = result.configOptions;
      } else if (what === "mode") {
        await this.call(
          "session/set_mode",
          this.conn.agent.request("session/set_mode", { sessionId, modeId: value }),
        );
      } else if (viaLegacyMethod) {
        await this.call(
          "session/set_model",
          this.conn.agent.request("session/set_model", { sessionId, modelId: value }),
        );
      }
      return [];
    } catch (error) {
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) throw error;
      return [
        `The engine refused the ${what} "${value}" (${messageOf(error)}); it uses its default.`,
      ];
    }
  }

  /** Sends one prompt and resolves when the turn ends. Each text becomes one content block. */
  async prompt(texts: string[]): Promise<{ stopReason: StopReason; usage: Usage | null }> {
    const prompt: acp.ContentBlock[] = texts.map((text) => ({ type: "text", text }));
    const request = this.conn.agent.request("session/prompt", {
      sessionId: this.requireSessionId(),
      prompt,
    });
    const response = await this.call("the prompt", request, null);
    return { stopReason: response.stopReason, usage: toUsage(response.usage) };
  }

  /** Asks the engine to end the running turn; the prompt then resolves `cancelled`. */
  async cancel(): Promise<void> {
    if (this.closing || this.engineSessionId === null) return;
    await this.conn.agent.notify("session/cancel", { sessionId: this.engineSessionId });
  }

  get alive(): boolean {
    return !this.closing && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  /** Stops the child and everything it started. Safe to call more than once. */
  async close(): Promise<void> {
    if (!this.closing) {
      this.closing = true;
      this.conn.close();
      this.stopping = stopProcessTree(this.proc);
    }
    await this.stopping;
    await this.exited;
  }

  private scrub(text: string): string {
    return this.secrets.reduce((result, secret) => result.split(secret).join("[redacted]"), text);
  }

  private requireSessionId(): string {
    if (this.engineSessionId === null) throw new Error("The engine session is not open");
    return this.engineSessionId;
  }

  /** Races a request against the child exiting and, for handshake requests, a deadline. */
  private async call<T>(
    what: string,
    request: Promise<T>,
    timeoutMs: number | null = HANDSHAKE_TIMEOUT_MS,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      if (timeoutMs !== null) {
        timer = setTimeout(
          () => reject(new Error(`The engine did not answer ${what} within ${timeoutMs / 1000} s`)),
          timeoutMs,
        );
      }
    });
    try {
      return await Promise.race([request, this.gone, deadline]);
    } catch (error) {
      // A dying engine closes stdout before it is reaped; its exit code and stderr say more
      // than "connection closed".
      if (this.conn.signal.aborted && !this.closing) {
        const problem = await Promise.race([this.exited, Bun.sleep(1_000).then(() => null)]);
        if (problem) throw new Error(problem);
      }
      if (error instanceof acp.RequestError) {
        if (what === "the prompt")
          throw new TurnFailedError(this.scrub(describeRequestError(error)), null, true);
        throw new Error(this.scrub(describeRequestError(error)));
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async drainStderr(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.proc.stderr) {
        this.stderrTail = (this.stderrTail + decoder.decode(chunk, { stream: true })).slice(
          -STDERR_TAIL_CHARS,
        );
      }
    } catch (error) {
      // The pipe breaks only when the child is gone, which `exited` reports.
      console.error("[engines] reading engine stderr failed:", messageOf(error));
    }
  }
}

/** The engine's message plus any detail string it attached. */
function describeRequestError(error: acp.RequestError): string {
  const data = error.data;
  let detail: string | null = null;
  if (typeof data === "string") detail = data;
  else if (data !== undefined && data !== null) {
    const record = z.record(z.string(), z.unknown()).safeParse(data).data ?? {};
    const text = [record.details, record.message, record.error].find(
      (value): value is string => typeof value === "string",
    );
    detail = text ?? JSON.stringify(data).slice(0, 500);
  }
  return detail && !error.message.includes(detail) ? `${error.message}: ${detail}` : error.message;
}
