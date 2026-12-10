// `vataha mcp-shim <url>`: lets an engine that only launches stdio MCP servers reach an HTTP
// one. JSON-RPC messages arrive one per line on stdin, go to the URL over Streamable HTTP,
// and every answer is written to stdout as one line. Stdout carries nothing else: problems
// become JSON-RPC errors there, and notes for a human go to stderr.

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import {
  ErrorCode,
  InitializeResultSchema,
  isInitializeRequest,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCMessage,
  JSONRPCMessageSchema,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";

export interface ShimIo {
  /** Chunks of the client's stdin; the shim stops when it ends. */
  input: AsyncIterable<Uint8Array>;
  /** Writes to stdout. */
  write(text: string): void;
  /** Writes a note for a human to stderr. */
  log(text: string): void;
}

const errorLine = (id: RequestId | null, code: number, message: string) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Bridges until the input ends. Never throws for a bad line or an unreachable server. */
export async function runMcpShim(url: URL, io: ShimIo): Promise<void> {
  const remote = new StreamableHTTPClientTransport(url);
  const initializeIds = new Set<RequestId>();
  let open = true;
  const write = (text: string) => {
    if (open) io.write(text);
  };

  remote.onmessage = (message) => {
    // Later requests must name the protocol version the server chose.
    if (isJSONRPCResultResponse(message) && initializeIds.delete(message.id)) {
      const result = InitializeResultSchema.safeParse(message.result);
      if (result.success) remote.setProtocolVersion(result.data.protocolVersion);
    }
    write(serializeMessage(message));
  };
  remote.onerror = (error) => io.log(`mcp-shim: ${error.message}`);

  const forward = (message: JSONRPCMessage) => {
    if (isJSONRPCRequest(message) && isInitializeRequest(message)) initializeIds.add(message.id);
    remote.send(message).catch((error: unknown) => {
      io.log(`mcp-shim: could not reach ${url.origin}: ${reasonOf(error)}`);
      if (isJSONRPCRequest(message)) {
        write(
          errorLine(
            message.id,
            ErrorCode.InternalError,
            `The MCP server did not answer: ${reasonOf(error)}`,
          ),
        );
      }
    });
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
  let pending = "";
  for await (const chunk of io.input) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) handleLine(line);
  }
  handleLine(pending + decoder.decode());

  // The client closed stdin: it is done with this server.
  open = false;
  await remote.close();
}
