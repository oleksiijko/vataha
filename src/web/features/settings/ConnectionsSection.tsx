import type { Engine, PublicConnection } from "@shared/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { CONNECTIONS_KEY, useConnections, useEngines } from "@/lib/data";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { toastFailure } from "@/ui/failure";
import { Hint, Term } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { Switch } from "@/ui/switch";
import { ConnectionDialog, originOf, TRANSPORT_LABEL } from "./ConnectionDialog";
import {
  AUDIENCE_SENTENCE,
  connectionAudience,
  connectionReach,
  DRIVER_LABEL,
} from "./engine-status";
import { Callout, SectionHeader } from "./parts";
import { SETTINGS_SECTIONS } from "./sections";

const SECTION = SETTINGS_SECTIONS[2];

type Editing = { connection: PublicConnection | null; key: number };

export function ConnectionsSection() {
  // A removed connection's row takes its dialog with it; focus moves to the row in its place.
  const section = useRef<HTMLElement>(null);
  useKeepFocus(section);
  const connections = useConnections();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState(false);
  const client = useQueryClient();

  const edit = (connection: PublicConnection | null) => {
    setEditing({ connection, key: Date.now() });
    setOpen(true);
  };
  const removedElsewhere = () => {
    void client.invalidateQueries({ queryKey: CONNECTIONS_KEY });
    toast.info("This connection was removed in another window.");
  };
  const saved = (connection: PublicConnection) =>
    client.setQueryData<PublicConnection[]>(CONNECTIONS_KEY, (list = []) =>
      list.some((c) => c.id === connection.id)
        ? list.map((c) => (c.id === connection.id ? connection : c))
        : [...list, connection],
    );

  const addButton = (
    <Button variant="outline" onClick={() => edit(null)}>
      <PlusIcon />
      Add connection
    </Button>
  );

  return (
    <section ref={section} aria-labelledby="settings-connections">
      <SectionHeader
        id="settings-connections"
        title={SECTION.label}
        description={SECTION.description}
        help={
          <Hint label="About connections">
            A connection is an MCP server: a program that gives agents extra tools, such as reading
            issues or querying a database. Every agent whose engine can use connections gets every
            connection that is on.
          </Hint>
        }
        action={connections.data && connections.data.length > 0 ? addButton : undefined}
      />
      <EngineLimits />
      {connections.isPending ? (
        <ListSkeleton rows={3} withLeading={false} />
      ) : connections.isError ? (
        <ErrorState
          title="Couldn't load connections"
          details={connections.error.message}
          action={
            <Button variant="outline" onClick={() => void connections.refetch()}>
              Try again
            </Button>
          }
        />
      ) : connections.data.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed border-border py-10"
          headline="No connections yet"
          description="Add one to give your agents tools like an issue tracker or a database."
          actions={[addButton]}
        />
      ) : (
        <ul className="rounded-lg border border-border bg-surface px-4" aria-label="Connections">
          {connections.data.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              onEdit={() => edit(connection)}
              onSaved={saved}
              onRemovedElsewhere={removedElsewhere}
            />
          ))}
        </ul>
      )}
      {editing && (
        <ConnectionDialog
          key={editing.key}
          connection={editing.connection}
          open={open}
          onOpenChange={setOpen}
          onSaved={saved}
          onRemovedElsewhere={removedElsewhere}
        />
      )}
    </section>
  );
}

const engineName = (engine: Engine) =>
  engine.drivers.length > 1 ? `${engine.label} (${DRIVER_LABEL[engine.driver]})` : engine.label;

/**
 * Installed engines whose agents don't all get connections, from their flags: named once
 * above the list, where it matters.
 */
function EngineLimits() {
  const engines = useEngines();
  const installed = (engines.data ?? []).filter((engine) => engine.status?.installed);
  const none = installed.filter((engine) => connectionReach(engine) === "none").map(engineName);
  const freely = installed
    .filter((engine) => connectionReach(engine) === "work-freely")
    .map(engineName);
  if (none.length === 0 && freely.length === 0) return null;
  return (
    <Callout tone="neutral" className="mb-3" data-testid="connection-engine-limits">
      {none.length > 0 && (
        <p>
          Agents on {none.join(", ")} don't get connections: {none.length === 1 ? "it" : "they"}{" "}
          can't take{" "}
          <Term definition="Model Context Protocol: the standard way to hand an agent extra tools.">
            MCP
          </Term>{" "}
          servers.
        </p>
      )}
      {freely.length > 0 && (
        <p>
          Agents on {freely.join(", ")} get connections only when set to “Work freely”: with “Ask
          first” the engine can't stop to ask, so a connection's tools are refused.
        </p>
      )}
      <p>{AUDIENCE_SENTENCE}</p>
    </Callout>
  );
}

function summary(connection: PublicConnection): string {
  if (connection.transport === "http") return originOf(connection.config.url);
  return [connection.config.command, ...connection.config.args].join(" ");
}

function secretNames(connection: PublicConnection): string[] {
  return connection.transport === "stdio"
    ? connection.config.envKeys
    : connection.config.headerNames;
}

type ConnectionRowProps = {
  connection: PublicConnection;
  onEdit: () => void;
  onSaved: (connection: PublicConnection) => void;
  onRemovedElsewhere: () => void;
};

function ConnectionRow({ connection, onEdit, onSaved, onRemovedElsewhere }: ConnectionRowProps) {
  const client = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.connections.update(connection.id, { enabled }),
    onSuccess: onSaved,
    onError: (error, enabled) =>
      error instanceof ApiError && error.status === 404
        ? onRemovedElsewhere()
        : toastFailure(`Couldn't turn ${connection.name} ${enabled ? "on" : "off"}`, error),
  });
  const secrets = secretNames(connection);
  const switchId = `connection-${connection.id}-enabled`;
  const audience = connectionAudience(useEngines().data ?? []);

  return (
    <li
      className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
      data-focus-row={connection.id}
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        <label htmlFor={switchId} className="min-w-0 font-medium text-ui">
          <Truncated>{connection.name}</Truncated>
        </label>
        <Truncated className="text-meta text-muted-foreground">
          {TRANSPORT_LABEL[connection.transport]}:{" "}
          <span className="font-mono text-mono">{summary(connection)}</span>
        </Truncated>
        <p className="text-meta text-muted-foreground">
          {audience}
          {secrets.length > 0 &&
            ` · ${secrets.length === 1 ? "Secret" : "Secrets"} set: ${secrets.join(", ")}`}
        </p>
      </div>
      <Switch
        id={switchId}
        checked={toggle.isPending ? toggle.variables : connection.enabled}
        disabled={toggle.isPending}
        onCheckedChange={(enabled) => toggle.mutate(enabled)}
      />
      <Button variant="ghost" size="sm" onClick={onEdit}>
        Edit
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`More for ${connection.name}`} size="icon-sm">
            <MoreHorizontalIcon />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>
            Remove connection…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${connection.name}?`}
        confirmLabel="Remove connection"
        onConfirm={async () => {
          await api.connections.remove(connection.id);
          client.setQueryData<PublicConnection[]>(CONNECTIONS_KEY, (list = []) =>
            list.filter((c) => c.id !== connection.id),
          );
        }}
      >
        <p>
          New sessions no longer get its tools, and its saved secrets are deleted. Sessions already
          open may keep it until they end. The server itself isn't touched.
        </p>
      </ConfirmDialog>
    </li>
  );
}
