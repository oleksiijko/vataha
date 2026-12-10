// The built-in MCP server's address. Its key identifies the calling session; it travels in the
// URL path (`/mcp/<key>`) or, where a URL would show in a process's arguments, in an
// Authorization header to `/mcp`.

import type { McpServerSpec } from "../sessions/types";

/** The built-in server's name as engines show it; never a product name. */
export const BUILTIN_SERVER_NAME = "crew";

export function builtinMcpSpec(baseUrl: string, key: string): McpServerSpec {
  return {
    name: BUILTIN_SERVER_NAME,
    transport: "http",
    url: `${baseUrl}/mcp/${encodeURIComponent(key)}`,
  };
}

/**
 * The built-in server with its key moved from the URL path to an Authorization header, for
 * launches that put the URL on a command line (`ps` shows every user's arguments). Any other
 * server is returned as it is.
 */
export function keyInHeader<S extends McpServerSpec>(spec: S): S;
export function keyInHeader(spec: McpServerSpec): McpServerSpec {
  if (spec.transport !== "http" || spec.name !== BUILTIN_SERVER_NAME) return spec;
  const [, base, key] = /^(.*\/mcp)\/([^/]+)$/.exec(spec.url) ?? [];
  if (base === undefined || key === undefined) return spec;
  const headers = { ...spec.headers, Authorization: `Bearer ${decodeURIComponent(key)}` };
  return { ...spec, url: base, headers };
}
