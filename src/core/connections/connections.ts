// External MCP servers the user attaches to every engine session (section 8).
// Secret values (env values, header values) are stored but never leave the core: every
// answer uses the public shape, and nothing here logs a configuration.

import {
  type Connection,
  type ConnectionPatch,
  connectionPatchSchema,
  idSchema,
  type NewConnection,
  newConnectionSchema,
  type PublicConnection,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import type { Db } from "../db/db";
import { connectionToRow, getConnection, insertRow, listConnections } from "../db/rows";
import { HttpError, json, type RouteContext, type RouteModule, readBody } from "../http/server";

export interface Connections {
  list(): PublicConnection[];
  create(input: NewConnection): PublicConnection;
  update(id: string, patch: ConnectionPatch): PublicConnection;
  remove(id: string): void;
  /** Enabled connections with their secrets, for engine sessions only. */
  enabled(): Connection[];
}

/**
 * Only the origin of a URL: user info, path, query and fragment can all carry a secret
 * (hosted MCP servers often put it in the path). The stored URL is write-only.
 */
function redactUrl(raw: string): string {
  if (!URL.canParse(raw)) return "(invalid URL)";
  const url = new URL(raw);
  const bare = url.pathname === "/" && url.search === "" && url.hash === "";
  return `${url.origin}/${bare ? "" : "…"}`;
}

/** Applies a map patch: a string sets a key, null removes it, omitted keys are kept. */
function mergeSecrets(
  stored: Record<string, string>,
  patch: Record<string, string | null> | undefined,
): Record<string, string> {
  const merged = { ...stored };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

export function toPublicConnection(c: Connection): PublicConnection {
  const base = { id: c.id, name: c.name, enabled: c.enabled, createdAt: c.createdAt };
  return c.transport === "stdio"
    ? {
        ...base,
        transport: "stdio",
        config: {
          command: c.config.command,
          args: c.config.args,
          envKeys: Object.keys(c.config.env),
        },
      }
    : {
        ...base,
        transport: "http",
        config: { url: redactUrl(c.config.url), headerNames: Object.keys(c.config.headers) },
      };
}

export function createConnections(db: Db): Connections {
  const find = (id: string): Connection => {
    const connection = idSchema.safeParse(id).success ? getConnection(db, id) : null;
    if (!connection) throw new HttpError(404, "There is no such connection.");
    return connection;
  };

  const assertNameFree = (name: string, exceptId: string | null) => {
    const taken = db
      .query<{ id: string }, [string]>("SELECT id FROM connections WHERE name = ?1 COLLATE NOCASE")
      .all(name)
      .some((row) => row.id !== exceptId);
    if (taken) throw new HttpError(409, `A connection named "${name}" already exists.`);
  };

  const save = (connection: Connection) => {
    const row = connectionToRow(connection);
    db.query(
      "UPDATE connections SET name = ?2, transport = ?3, config = ?4, enabled = ?5 WHERE id = ?1",
    ).run(row.id, row.name, row.transport, row.config, row.enabled);
  };

  return {
    list: () => listConnections(db).map(toPublicConnection),
    create(input) {
      assertNameFree(input.name, null);
      const connection: Connection = { ...input, id: newId(), createdAt: Date.now() };
      insertRow(db, "connections", connectionToRow(connection));
      return toPublicConnection(connection);
    },
    update(id, patch) {
      const current = find(id);
      if (patch.name !== undefined) assertNameFree(patch.name, id);
      const name = patch.name ?? current.name;
      const enabled = patch.enabled ?? current.enabled;
      const change = patch.config ?? {};
      let next: Connection;
      if (current.transport === "stdio") {
        if (change.url !== undefined || change.headers !== undefined) {
          throw new HttpError(
            400,
            "This connection runs a command; change its command, args or env.",
          );
        }
        next = {
          ...current,
          name,
          enabled,
          config: {
            command: change.command ?? current.config.command,
            args: change.args ?? current.config.args,
            env: mergeSecrets(current.config.env, change.env),
          },
        };
      } else {
        if (change.command !== undefined || change.args !== undefined || change.env !== undefined) {
          throw new HttpError(400, "This connection uses a URL; change its url or headers.");
        }
        next = {
          ...current,
          name,
          enabled,
          config: {
            url: change.url ?? current.config.url,
            headers: mergeSecrets(current.config.headers, change.headers),
          },
        };
      }
      save(next);
      return toPublicConnection(next);
    },
    remove(id) {
      find(id);
      db.query("DELETE FROM connections WHERE id = ?1").run(id);
    },
    enabled: () => listConnections(db).filter((c) => c.enabled),
  };
}

const connectionId = (ctx: RouteContext) => ctx.params.id ?? "";

export function connectionRoutes(deps: { connections: Connections }): RouteModule {
  const { connections } = deps;
  return [
    { method: "GET", path: "/api/connections", handler: () => json(connections.list()) },
    {
      method: "POST",
      path: "/api/connections",
      handler: async ({ req }) =>
        json(connections.create(await readBody(req, newConnectionSchema)), 201),
    },
    {
      method: "PATCH",
      path: "/api/connections/:id",
      handler: async (ctx) =>
        json(connections.update(connectionId(ctx), await readBody(ctx.req, connectionPatchSchema))),
    },
    {
      method: "DELETE",
      path: "/api/connections/:id",
      handler: (ctx) => {
        connections.remove(connectionId(ctx));
        return new Response(null, { status: 204 });
      },
    },
  ];
}
