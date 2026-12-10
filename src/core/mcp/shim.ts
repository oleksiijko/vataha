// `vataha mcp-shim <url>`: lets an engine that only launches stdio MCP servers reach an HTTP
// one. JSON-RPC messages arrive one per line on stdin, go to the URL over Streamable HTTP,
// and every answer is written to stdout as one line. Stdout carries nothing else: problems
// become JSON-RPC errors there, and notes for a human go to stderr.
//
// Every request the client sends gets exactly one answer: the server's, or an error when the
// server's answer stream ends or breaks without one, or when stdin closes first.

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  InitializeResultSchema,
  isInitializeRequest,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCMessage,
  JSONRPCMessageSchema,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/** The longest input line the shim accepts, the same cap as the core's request bodies. */
export const SHIM_MAX_LINE_BYTES = 8 * 1024 * 1024;

export interface ShimIo {
  /** Chunks of the client's stdin; the shim stops when it ends. */
  input: AsyncIterable<Uint8Array>;
  /** Writes to stdout. */
  write(text: string): void;
  /** Writes a note for a human to stderr. */
  log(text: string): void;
}

export interface ShimOptions {
  /** Sent with every request (a connection's headers, from VATAHA_MCP_HEADERS). */
  headers?: Record<string, string>;
}

const headersSchema = z.record(z.string(), z.string());

/** Parses VATAHA_MCP_HEADERS (a JSON object of header names to values); {} when unset. */
export function headersFromEnv(value: string | undefined): Record<string, string> {
  if (value === undefined || value.trim() === "") return {};
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    throw new Error("VATAHA_MCP_HEADERS must be a JSON object of header names to values");
  }
  const parsed = headersSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("VATAHA_MCP_HEADERS must be a JSON object of header names to string values");
  }
  return parsed.data;
}

const errorLine = (id: RequestId | null, code: number, message: string) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The ids of the requests in a POST body the transport is about to send. */
function requestIdsIn(body: unknown): RequestId[] {
  if (typeof body !== "string") return [];
  try {
    const data: unknown = JSON.parse(body);
    const messages = Array.isArray(data) ? data : [data];
    return messages.filter((m) => isJSONRPCRequest(m)).map((m) => m.id);
  } catch {
    return [];
  }
}

/**
 * Reads an SSE answer stream to its end and reports which of `ids` it answered. The
 * transport reads its own copy of the same bytes, so a reply seen here also reaches the client.
 */
async function repliesIn(stream: ReadableStream<Uint8Array>, ids: RequestId[]) {
  const answered = new Set<RequestId>();
  let data: string[] = [];
  const dispatch = () => {
    if (data.length === 0) return;
    try {
      const message = JSONRPCMessageSchema.safeParse(JSON.parse(data.join("\n")));
      if (
        message.success &&
        (isJSONRPCResultResponse(message.data) || isJSONRPCErrorResponse(message.data)) &&
        message.data.id !== undefined &&
        ids.includes(message.data.id)
      ) {
        answered.add(message.data.id);
      }
    } catch {
      // Not JSON: the transport reports it; it answers nothing.
    }
    data = [];
  };
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split(/\r\n|\r|\n/);
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") dispatch();
      else if (line.startsWith("data:")) data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
    }
  }
  dispatch();
  return answered;
}

/** Bridges until the input ends. Never throws for a bad line or an unreachable server. */
export async function runMcpShim(url: URL, io: ShimIo, options: ShimOptions = {}): Promise<void> {
  const initializeIds = new Set<RequestId>();
  /** Client requests still waiting for an answer. */
  const pending = new Set<RequestId>();
  /** Requests whose answer comes on an event stream; that stream's end settles them. */
  const streamed = new Set<RequestId>();
  let open = true;
  const write = (text: string) => {
    if (open) io.write(text);
  };
  /** Answers a still-pending request with an error; a later reply for it is dropped. */
  const fail = (id: RequestId, message: string) => {
    if (!pending.delete(id)) return;
    streamed.delete(id);
    write(errorLine(id, ErrorCode.InternalError, message));
  };

  const watchedFetch: FetchLike = async (input, init) => {
    const response = await fetch(input, init);
    const ids = init?.method === "POST" ? requestIdsIn(init.body) : [];
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (ids.length === 0 || !response.ok || !response.body || type !== "text/event-stream") {
      return response;
    }
    const [forTransport, forShim] = response.body.tee();
    for (const id of ids) streamed.add(id);
    repliesIn(forShim, ids).then(
      (answered) => {
        for (const id of ids) {
          if (!answered.has(id)) fail(id, "The MCP server ended its answer without a reply");
        }
      },
      (error: unknown) => {
        for (const id of ids) {
          fail(id, `The MCP server's answer broke off: ${reasonOf(error)}`);
        }
      },
    );
    return new Response(forTransport, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  const remote = new StreamableHTTPClientTransport(url, {
    fetch: watchedFetch,
    requestInit: { headers: options.headers ?? {} },
  });

  remote.onmessage = (message) => {
    if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
      const id = message.id;
      // An answer for a request that was already failed (or never sent) must not reach the client.
      if (id === undefined || !pending.delete(id)) return;
      streamed.delete(id);
      // Later requests must name the protocol version the server chose.
      if (isJSONRPCResultResponse(message) && initializeIds.delete(id)) {
        const result = InitializeResultSchema.safeParse(message.result);
        if (result.success) remote.setProtocolVersion(result.data.protocolVersion);
      }
    }
    write(serializeMessage(message));
  };
  remote.onerror = (error) => io.log(`mcp-shim: ${error.message}`);

  const forward = (message: JSONRPCMessage) => {
    const id = isJSONRPCRequest(message) ? message.id : null;
    if (id !== null) {
      pending.add(id);
      if (isInitializeRequest(message)) initializeIds.add(id);
    }
    remote.send(message).then(
      () => {
        // A JSON answer has been delivered by now; a request answered by neither JSON nor a
        // stream (a bare 202, say) would otherwise wait forever.
        if (id !== null && !streamed.has(id)) fail(id, "The MCP server sent no reply");
      },
      (error: unknown) => {
        io.log(`mcp-shim: could not reach ${url.origin}: ${reasonOf(error)}`);
        if (id !== null) fail(id, `The MCP server did not answer: ${reasonOf(error)}`);
      },
    );
  };

  /** One input line: forwarded, or answered with why it was not. */
  const handleLine = (line: string) => {
    if (line.trim() === "") return;
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      write(errorLine(null, ErrorCode.ParseError, "Parse error: each line must be one JSON value"));
      return;
    }
    const message = JSONRPCMessageSchema.safeParse(data);
    if (!message.success) {
      write(
        errorLine(null, ErrorCode.InvalidRequest, "Invalid request: not a JSON-RPC 2.0 message"),
      );
      return;
    }
    forward(message.data);
  };

  await remote.start();
  const decoder = new TextDecoder();
  let buffered = "";
  // Set while the rest of a line that was too long is skipped.
  let skipping = false;
  const tooLong = () =>
    write(
      errorLine(
        null,
        ErrorCode.InvalidRequest,
        `Invalid request: a line must be under ${SHIM_MAX_LINE_BYTES} bytes`,
      ),
    );
  for await (const chunk of io.input) {
    const lines = (buffered + decoder.decode(chunk, { stream: true })).split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (skipping) skipping = false;
      else handleLine(line);
    }
    // UTF-8 takes at most 3 bytes per UTF-16 unit, so short buffers need no byte count.
    if (
      buffered.length * 3 > SHIM_MAX_LINE_BYTES &&
      Buffer.byteLength(buffered) > SHIM_MAX_LINE_BYTES
    ) {
      if (!skipping) tooLong();
      skipping = true;
      buffered = "";
    }
  }
  if (!skipping) handleLine(buffered + decoder.decode());

  // The client closed stdin: it is done with this server. Requests still in flight get an
  // answer now rather than never.
  for (const id of [...pending]) fail(id, "The client closed the connection before the reply");
  open = false;
  await remote.close();
}
