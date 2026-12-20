import { type HostingConnection, hostingHostSchema, hostingSaveSchema } from "@shared/git-hosting";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Input } from "@/ui/input";
import { SettingGroup, SettingRow } from "./parts";

export const HOSTING_KEY = ["git-hosting"] as const;

export function HostingForm({ connections }: { connections: HostingConnection[] }) {
  const client = useQueryClient();
  const list = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(list);
  const [editing, setEditing] = useState<HostingConnection | null>(null);
  const [host, setHost] = useState("");
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const guard = useGuardedAction();
  const { busy } = guard;
  const [problem, setProblem] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState<HostingConnection | null>(null);
  const [conflict, setConflict] = useState(false);
  function edit(connection: HostingConnection) {
    setEditing(connection);
    setHost(connection.host);
    setUsername(connection.username);
    setToken("");
    setProblem(null);
    setConflict(false);
  }
  async function failed(error: unknown) {
    setProblem(describeFailure(error).message);
    setConflict(error instanceof ApiError && error.status === 409);
    // Reload displayed revisions, but require explicit adoption before another write.
    await client.invalidateQueries({ queryKey: HOSTING_KEY });
  }
  return (
    <div ref={list}>
      <SettingGroup>
        {connections.map((connection) => (
          <SettingRow
            key={connection.host}
            label={connection.host}
            description={
              connection.saved
                ? "Saved token"
                : connection.provider === "github"
                  ? "Uses gh’s sign-in when available"
                  : "No saved token"
            }
          >
            <div className="flex flex-wrap gap-2" data-focus-row={connection.host}>
              <Button
                variant="outline"
                disabled={busy || editing !== null}
                onClick={() => edit(connection)}
              >
                {connection.saved ? "Replace token" : "Connect"}
              </Button>
              {connection.saved && (
                <Button
                  variant="ghost"
                  disabled={busy || editing !== null}
                  onClick={() => setForgetting(connection)}
                >
                  Forget
                </Button>
              )}
            </div>
          </SettingRow>
        ))}
      </SettingGroup>
      <Button
        className="mt-3"
        variant="outline"
        disabled={busy || editing !== null}
        onClick={() =>
          edit({
            host: "",
            provider: "gitlab",
            revision: 0,
            saved: false,
            username: "",
          })
        }
      >
        Add GitLab host
      </Button>
      {editing && (
        <form
          data-focus-row={editing.host || "new-host"}
          className="mt-4 grid max-w-lg gap-3 rounded-lg border border-border p-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (guard.isRunning() || conflict) return;
            const parsed = hostingSaveSchema.safeParse({
              host,
              provider: editing.provider,
              expectedRevision: editing.revision,
              token,
              username,
            });
            if (!parsed.success) {
              setProblem(parsed.error.issues[0]?.message ?? "Check the connection fields.");
              return;
            }
            setProblem(null);
            await guard.run(async () => {
              client.setQueryData(HOSTING_KEY, await api.hosting.save(parsed.data));
              setToken("");
              setEditing(null);
            }, failed);
          }}
        >
          <div className="grid gap-1">
            <label className="text-ui font-medium" htmlFor="hosting-host">
              Host
            </label>
            <Input
              id="hosting-host"
              value={host}
              disabled={busy || !!editing.host}
              onChange={(event) => setHost(event.target.value)}
              placeholder="gitlab.example.com"
              aria-describedby={problem ? "hosting-error" : undefined}
            />
          </div>
          {editing.provider === "bitbucket" && (
            <div className="grid gap-1">
              <label className="text-ui font-medium" htmlFor="hosting-user">
                Atlassian email
              </label>
              <Input
                id="hosting-user"
                type="email"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                disabled={busy}
              />
            </div>
          )}
          <div className="grid gap-1">
            <label className="text-ui font-medium" htmlFor="hosting-token">
              Token
            </label>
            <Input
              id="hosting-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              disabled={busy}
              aria-describedby={problem ? "hosting-error" : undefined}
            />
          </div>
          {problem && (
            <p id="hosting-error" role="alert" className="text-ui text-danger-foreground">
              {problem}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || conflict}>
              {busy ? "Saving…" : "Save connection"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setToken("");
                setProblem(null);
              }}
            >
              Cancel
            </Button>
            {conflict && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const normalized = hostingHostSchema.safeParse(host);
                  const current = connections.find(
                    (connection) => normalized.success && connection.host === normalized.data,
                  );
                  if (current) setEditing(current);
                  setConflict(false);
                  setProblem(null);
                }}
              >
                Use latest revision
              </Button>
            )}
          </div>
        </form>
      )}
      {!editing && problem && (
        <p role="alert" className="mt-3 text-ui text-danger-foreground">
          {problem}
        </p>
      )}
      <ConfirmDialog
        actionGuard={guard}
        onFocusLost={restoreFocus}
        open={forgetting !== null}
        onOpenChange={(open) => {
          if (!open) setForgetting(null);
        }}
        title={`Forget the token for ${forgetting?.host ?? "this host"}?`}
        confirmLabel="Forget token"
        onConfirm={async () => {
          if (!forgetting) return;
          try {
            client.setQueryData(
              HOSTING_KEY,
              await api.hosting.forget(forgetting.host, forgetting.revision),
            );
            setForgetting(null);
            setProblem(null);
          } catch (error) {
            await failed(error);
            setForgetting(null);
            throw error;
          }
        }}
      >
        The saved credential will be deleted from this computer. Reconnect to use it again.
      </ConfirmDialog>
    </div>
  );
}
