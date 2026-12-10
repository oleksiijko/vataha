import { stateSchema } from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import { getToken, request } from "@/lib/api";
import { type LiveStatus, useLiveStatus } from "@/lib/live";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Card, CardContent } from "@/ui/card";

const LIVE_LABEL: Record<LiveStatus, string> = {
  connecting: "Connecting",
  connected: "Connected",
  reconnecting: "Reconnecting",
  unauthorized: "Not signed in",
};

const COUNTS = ["projects", "agents", "tasks", "rooms", "flows", "engines"] as const;

/** Proves the whole path works: token, HTTP, the WebSocket and the database. */
export function StatusPage() {
  const live = useLiveStatus();
  const state = useQuery({
    queryKey: ["state"],
    queryFn: ({ signal }) => request("GET", "/api/state", stateSchema, { signal }),
    enabled: getToken() !== null,
  });

  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col items-center justify-center gap-6 p-6">
      <img src="/vataha-icon.svg" alt="" className="size-14" />
      <h1 className="text-2xl font-semibold tracking-tight">Vataha</h1>
      <Badge
        role="status"
        variant={
          live === "connected" ? "default" : live === "unauthorized" ? "destructive" : "secondary"
        }
      >
        {LIVE_LABEL[live]}
      </Badge>
      {live === "unauthorized" ? (
        <p className="text-center text-sm text-muted-foreground">
          Open Vataha from the link it printed in your terminal.
        </p>
      ) : (
        <Card className="w-full">
          <CardContent>
            {state.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
            {state.isError && (
              <div className="flex flex-col items-start gap-3">
                <p className="text-sm text-destructive">{state.error.message}</p>
                <Button variant="outline" size="sm" onClick={() => void state.refetch()}>
                  Try again
                </Button>
              </div>
            )}
            {state.isSuccess && (
              <dl className="grid grid-cols-3 gap-4">
                {COUNTS.map((key) => (
                  <div key={key} className="flex flex-col gap-1">
                    <dt className="text-xs text-muted-foreground capitalize">{key}</dt>
                    <dd className="text-xl font-medium tabular-nums">{state.data[key].length}</dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>
      )}
    </main>
  );
}
