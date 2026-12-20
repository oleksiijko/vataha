import type { Agent } from "@shared/contracts";
import { Check, ChevronDown, Info, Plus, Search } from "lucide-react";
import { useState } from "react";
import { autonomyLabel } from "@/features/settings/engine-status";
import { useAgents, useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar } from "@/ui/identity";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { AgentEditor } from "./AgentEditor";
import { AgentSummary } from "./AgentSummary";
import { type EngineReadiness, engineReadiness } from "./agent-form";

const READINESS: Record<EngineReadiness["kind"], string> = {
  ready: "Ready",
  missing: "Engine missing",
  unchecked: "Not checked",
  not_installed: "Not installed",
  signed_out: "Sign in needed",
  problem: "Needs attention",
};

/** One picker for task drafts and flow roles. Its nested editor keeps the surrounding draft. */
export function AgentPicker({
  id,
  label,
  value,
  agents,
  onChange,
  error,
  disabled,
  projectId,
}: {
  id: string;
  label?: string;
  value: string;
  agents: readonly Agent[];
  onChange: (id: string, agent: Agent) => void;
  error?: string;
  disabled?: boolean;
  projectId?: string;
}) {
  const engines = useEngines().data ?? [];
  const agentQuery = useAgents();
  const live = agentQuery.data ?? agents;
  const choices = [
    ...new Map([...agents, ...live].map((agent) => [agent.id, agent])).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const selected = choices.find((agent) => agent.id === value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<Agent | null>(null);
  const [creating, setCreating] = useState(false);
  const matching = choices.filter((agent) => {
    const engine = engines.find((item) => item.id === agent.engineId);
    return `${agent.name} ${engine?.label ?? agent.engineId} ${agent.model ?? ""}`
      .toLocaleLowerCase()
      .includes(query.toLocaleLowerCase());
  });
  const control = (
    <div className="flex min-w-0 items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            variant="outline"
            disabled={disabled}
            aria-label={label ?? "Agent"}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
            className="min-w-0 flex-1 justify-start"
          >
            {selected && <AgentAvatar name={selected.name} color={selected.color} size="sm" />}
            <Truncated>
              {selected?.name ?? (value ? "Agent unavailable" : "Choose an agent")}
            </Truncated>
            <ChevronDown className="ml-auto" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)] p-1">
          <div className="flex items-center gap-2 border-b border-border px-2 pb-1">
            <Search aria-hidden className="size-4 text-muted-foreground" />
            <Input
              aria-label="Find an agent"
              placeholder="Find an agent…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                event.stopPropagation();
                const first = matching[0];
                if (!first) return;
                onChange(first.id, first);
                setOpen(false);
                setQuery("");
              }}
              className="border-0 bg-transparent shadow-none"
            />
          </div>
          <ul aria-label="Choose an agent" className="max-h-72 overflow-y-auto py-1">
            {agentQuery.isPending && !choices.length && (
              <li role="status" className="p-3 text-ui text-muted-foreground">
                Loading agents…
              </li>
            )}
            {agentQuery.isError && (
              <li className="p-3 text-ui">
                <div role="alert">
                  <FailureMessage failure={describeFailure(agentQuery.error)} />
                </div>
                <Button variant="link" onClick={() => void agentQuery.refetch()}>
                  Try again
                </Button>
              </li>
            )}
            {matching.map((agent) => {
              const engine = engines.find((item) => item.id === agent.engineId);
              const readiness = engineReadiness(engine);
              const access = autonomyLabel(agent.autonomy, engine?.driver);
              const model =
                engine?.models.find((item) => item.id === agent.model)?.name ??
                agent.model ??
                "Engine default";
              return (
                <li key={agent.id} className="flex items-center gap-1 rounded-md hover:bg-accent">
                  <button
                    type="button"
                    aria-label={`${agent.name} · ${engine?.label ?? agent.engineId} · ${model} · ${access} · ${READINESS[readiness.kind]}`}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-2 text-left"
                    onClick={() => {
                      onChange(agent.id, agent);
                      setOpen(false);
                      setQuery("");
                    }}
                  >
                    <AgentAvatar name={agent.name} color={agent.color} size="sm" />
                    <span className="grid min-w-0 gap-0.5">
                      <Truncated className="font-medium text-ui">{agent.name}</Truncated>
                      <Truncated className="text-meta text-muted-foreground">
                        {engine?.label ?? agent.engineId} · {model}
                      </Truncated>
                      <span className="text-meta text-muted-foreground">
                        {access} · {READINESS[readiness.kind]}
                      </span>
                    </span>
                    {value === agent.id && (
                      <Check aria-label="Selected" className="ml-auto size-4 shrink-0" />
                    )}
                  </button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Details for ${agent.name}`}
                    onClick={() => {
                      setOpen(false);
                      setDetails(agent);
                    }}
                  >
                    Details
                  </Button>
                </li>
              );
            })}
            {matching.length === 0 && !agentQuery.isPending && !agentQuery.isError && (
              <li className="p-3 text-ui text-muted-foreground">
                {choices.length ? "No matching agents." : "No agents yet."}
              </li>
            )}
          </ul>
          <Button
            variant="ghost"
            className="w-full justify-start border-t border-border"
            onClick={() => {
              setOpen(false);
              setCreating(true);
            }}
          >
            <Plus />
            New agent…
          </Button>
        </PopoverContent>
      </Popover>
      {selected && (
        <IconButton
          size="icon-sm"
          disabledReason={disabled ? "Wait for the current change to finish." : undefined}
          label={`Details for ${selected.name}`}
          onClick={() => setDetails(selected)}
        >
          <Info />
        </IconButton>
      )}
    </div>
  );
  return (
    <>
      {label ? (
        <Field id={id} label={label} error={error}>
          {control}
        </Field>
      ) : (
        control
      )}
      <Dialog open={details !== null} onOpenChange={(next) => !next && setDetails(null)}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{details?.name}</DialogTitle>
            <DialogDescription className="sr-only">Agent settings</DialogDescription>
          </DialogHeader>
          {details && (
            <AgentSummary
              settings={details}
              engine={engines.find((engine) => engine.id === details.engineId)}
            />
          )}
        </DialogContent>
      </Dialog>
      <AgentEditor
        open={creating}
        agent={null}
        agents={choices}
        engines={engines}
        projectId={projectId}
        onClose={() => setCreating(false)}
        onCreated={(agent) => {
          onChange(agent.id, agent);
          setOpen(true);
        }}
      />
    </>
  );
}
