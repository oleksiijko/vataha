import type { Agent, Engine, Task } from "@shared/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { HistoryIcon, SquareSlashIcon } from "lucide-react";
import { useRef, useState } from "react";
import { connectionReach } from "@/features/settings/engine-status";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { PromptLibrary } from "./PromptLibrary";

export function ComposerTools({
  task,
  engine,
  agent,
  text,
  onInsert,
}: {
  task: Task;
  engine: Engine | null;
  agent: Agent | null;
  text: string;
  onInsert: (text: string) => void;
}) {
  return (
    <>
      <PromptLibrary text={text} onInsert={onInsert} />
      <SentHistory taskId={task.id} onInsert={onInsert} />
      <Capabilities task={task} engine={engine} agent={agent} onInsert={onInsert} />
    </>
  );
}
function SentHistory({ taskId, onInsert }: { taskId: string; onInsert: (text: string) => void }) {
  const insertion = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ["sent-history", taskId],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => api.composer.history(taskId, pageParam, signal),
    getNextPageParam: (page) => page.before ?? undefined,
    enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <IconButton label="History" className="w-auto px-2">
          <HistoryIcon aria-hidden />
          <span className="hidden @2xl/composer:inline">History</span>
        </IconButton>
      </DialogTrigger>
      <DialogContent
        // While history loads, focusing the only button opens its tooltip and consumes Escape.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (insertion.current !== null) {
            event.preventDefault();
            onInsert(insertion.current);
            insertion.current = null;
          }
        }}
      >
        <DialogTitle>Sent messages</DialogTitle>
        {query.isLoading && <p role="status">Loading messages…</p>}
        {query.error && (
          <div role="alert">
            <FailureMessage failure={describeFailure(query.error)} />
            <Button variant="ghost" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {query.data?.pages[0]?.messages.length === 0 && (
          <p className="text-ui text-muted-foreground">No sent messages yet.</p>
        )}
        <div className="max-h-96 space-y-2 overflow-auto">
          {query.data?.pages
            .flatMap((page) => page.messages)
            .map((message) => (
              <div key={message.id} className="rounded-md border border-border p-3">
                <p className="max-h-40 overflow-auto whitespace-pre-wrap text-ui">{message.text}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    insertion.current = message.text;
                    setOpen(false);
                  }}
                >
                  Insert to resend
                </Button>
              </div>
            ))}
        </div>
        {query.hasNextPage && (
          <Button
            variant="ghost"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Earlier messages
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
function Capabilities({
  task,
  engine,
  agent,
  onInsert,
}: {
  task: Task;
  engine: Engine | null;
  agent: Agent | null;
  onInsert: (text: string) => void;
}) {
  const insertion = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const commands = useQuery({
    queryKey: ["commands", task.id],
    queryFn: ({ signal }) => api.composer.commands(task.id, signal),
    enabled: open,
  });
  const skills = useQuery({
    queryKey: ["engine-skills", engine?.id, task.projectId],
    queryFn: ({ signal }) => api.engines.skills(engine?.id ?? "", task.projectId, signal),
    enabled: open && !!engine,
  });
  const reach = engine
    ? connectionReach({ ...engine, driver: task.launch?.driver ?? engine.driver })
    : "never";
  const canConnect =
    reach === "always" ||
    (reach === "free-only" && (task.launch?.autonomy ?? agent?.autonomy) === "free");
  const connections = useQuery({
    queryKey: ["connections"],
    queryFn: ({ signal }) => api.connections.list(signal),
    enabled: open && canConnect,
  });
  const entries = [
    ...(commands.data ?? []).map((command) => ({
      key: `command:${command.name}`,
      name: `/${command.name}`,
      description: command.description,
      insert: `/${command.name} `,
      kind: "Command",
    })),
    ...(skills.data?.skills ?? []).map((skill) => ({
      key: `skill:${skill.name}`,
      name: skill.name,
      description: skill.description,
      insert: `Use the ${skill.name} skill. `,
      kind: "Skill",
    })),
    ...(canConnect ? (connections.data ?? []) : [])
      .filter((connection) => connection.enabled)
      .map((connection) => ({
        key: `connection:${connection.id}`,
        name: connection.name,
        description: "Configured connection",
        insert: `Use the ${connection.name} MCP server. `,
        kind: "MCP server",
      })),
  ].filter((entry) =>
    `${entry.name} ${entry.description}`.toLowerCase().includes(filter.toLowerCase()),
  );
  const error = commands.error ?? skills.error ?? connections.error;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <IconButton label="Skills & commands" className="w-auto px-2">
          <SquareSlashIcon aria-hidden />
          <span className="hidden @2xl/composer:inline">Skills & commands</span>
        </IconButton>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (insertion.current !== null) {
            event.preventDefault();
            onInsert(insertion.current);
            insertion.current = null;
          }
        }}
      >
        <DialogTitle>Skills & commands</DialogTitle>
        <Input
          aria-label="Find a skill or command"
          placeholder="Find a skill or command"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        {(commands.isLoading || skills.isLoading || connections.isLoading) && (
          <p role="status">Reading available capabilities…</p>
        )}
        {error && (
          <div role="alert">
            <FailureMessage failure={describeFailure(error)} />
            <Button
              variant="ghost"
              onClick={() => {
                void commands.refetch();
                if (engine) void skills.refetch();
                if (canConnect) void connections.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {skills.data?.warnings.map((warning) => (
          <p key={warning} className="text-meta text-warning-foreground">
            {warning}
          </p>
        ))}
        {!error && !commands.isLoading && !skills.isLoading && entries.length === 0 && (
          <p className="text-ui text-muted-foreground">
            No matching capabilities reported. Commands appear after the first turn.
          </p>
        )}
        <div className="max-h-80 space-y-1 overflow-auto">
          {entries.map((entry) => (
            <Button
              key={entry.key}
              variant="ghost"
              className="h-auto w-full flex-col items-start whitespace-normal py-2 text-left"
              onClick={() => {
                insertion.current = entry.insert;
                setOpen(false);
              }}
            >
              <span>
                {entry.name} <span className="text-meta text-muted-foreground">{entry.kind}</span>
              </span>
              <span className="text-meta text-muted-foreground">{entry.description}</span>
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
