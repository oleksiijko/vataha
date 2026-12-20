import { type HostingConnection, type HostingSave, hostingSecretSchema } from "@shared/git-hosting";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getSetting } from "../db/rows";

export function hostingConnections(db: Db) {
  function secret(host: string) {
    const row = db
      .query<{ data: string }, [string]>("SELECT data FROM git_hosting WHERE host = ?1")
      .get(host);
    return row ? hostingSecretSchema.parse(JSON.parse(row.data)) : null;
  }
  function list(): HostingConnection[] {
    const hosts = new Set([
      "github.com",
      "gitlab.com",
      "bitbucket.org",
      ...db
        .query<{ host: string }, []>("SELECT host FROM git_hosting ORDER BY host")
        .all()
        .map((row) => row.host),
    ]);
    return [...hosts].map((host) => {
      const found = secret(host);
      const provider =
        found?.provider ??
        (host === "github.com" ? "github" : host === "bitbucket.org" ? "bitbucket" : "gitlab");
      return {
        host,
        provider,
        revision: found?.revision ?? 0,
        saved:
          host === "github.com"
            ? typeof getSetting(db, "github.token") === "string"
            : !!found?.token,
        username: found?.username ?? "",
      };
    });
  }
  function write(input: Omit<HostingSave, "token"> & { token: string | null }) {
    transaction(db, () => {
      const revision = requireRevision(secret(input.host)?.revision ?? 0, input.expectedRevision);
      const { expectedRevision: _, ...fields } = input;
      // GitHub keeps its existing private settings key; never duplicate the credential.
      if (input.host === "github.com") {
        if (input.token === null) db.query("DELETE FROM settings WHERE key = 'github.token'").run();
        else
          db.query(
            "INSERT INTO settings (key, value) VALUES ('github.token', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          ).run(JSON.stringify(input.token));
      }
      db.query(
        "INSERT INTO git_hosting (host, data) VALUES (?1, ?2) ON CONFLICT(host) DO UPDATE SET data = excluded.data",
      ).run(
        input.host,
        JSON.stringify({
          ...fields,
          token: input.host === "github.com" ? null : input.token,
          revision,
        }),
      );
    });
    db.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
    return list();
  }
  return {
    list,
    secret,
    save: (input: HostingSave) => write(input),
    forget(host: string, expectedRevision: number) {
      const found = list().find((connection) => connection.host === host);
      return write({
        host,
        provider: found?.provider ?? "gitlab",
        username: "",
        token: null,
        expectedRevision,
      });
    },
  };
}
