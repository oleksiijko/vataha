import { cloneInputSchema } from "@shared/clone";
import type { Project } from "@shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { api } from "@/lib/api";
import { applyLocally, reloadAfterConflict, useStateQuery } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";

export function CloneProjectForm({
  jobId,
  onJob,
  onCreated,
  onClose,
}: {
  jobId: string | null;
  onJob: (id: string | null) => void;
  onCreated: (project: Project) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const agents = useStateQuery().data?.agents ?? [];
  const [source, setSource] = useState("");
  const [path, setPath] = useState("");
  const [explain, setExplain] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const query = useQuery({
    queryKey: ["clone", jobId],
    queryFn: ({ signal }) => api.clones.get(jobId ?? "", signal),
    enabled: jobId !== null,
    refetchInterval: (query) =>
      ["cloning", "cancelling"].includes(query.state.data?.state ?? "cloning") ? 750 : false,
  });
  async function start() {
    if (busy) return;
    const parsed = cloneInputSchema.safeParse({
      source,
      path,
      ...(explain ? { explainAgentId: agentId } : {}),
    });
    if (!parsed.success) {
      setFailure({
        message: parsed.error.issues[0]?.message ?? "Check the repository details.",
        details: null,
      });
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const job = await api.clones.start(parsed.data);
      client.setQueryData(["clone", job.id], job);
      onJob(job.id);
    } catch (error) {
      setFailure(describeFailure(error));
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (busy || !query.data) return;
    setBusy(true);
    setFailure(null);
    try {
      client.setQueryData(
        ["clone", jobId],
        await api.clones.cancel(query.data.id, query.data.revision),
      );
    } catch (error) {
      setFailure(describeFailure(error));
      try {
        await reloadAfterConflict(error, client, { queryKey: ["clone", jobId] });
      } catch (reloadError) {
        setFailure(describeFailure(reloadError));
      }
    } finally {
      setBusy(false);
    }
  }
  const job = query.data;
  return (
    <div className="grid gap-4">
      {jobId ? (
        <>
          {query.isPending && <p role="status">Loading clone progress…</p>}
          {query.error && (
            <div role="alert">
              <FailureMessage failure={describeFailure(query.error)} />
              <Button variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
              <Button variant="ghost" onClick={() => onJob(null)}>
                Back to clone form
              </Button>
            </div>
          )}
          {job && (
            <>
              <p role="status" className="text-ui">
                {job.state === "cancelling"
                  ? "Cancelling…"
                  : job.state === "cancelled"
                    ? "Cancelled"
                    : job.state === "failed"
                      ? "Clone failed"
                      : job.progress}
              </p>
              <code className="break-all text-mono text-muted-foreground">{job.path}</code>
              {job.error && (
                <div role="alert" className="text-ui text-danger-foreground">
                  {job.error}
                </div>
              )}
              {job.state === "cloning" && !job.project && (
                <Button variant="outline" disabled={busy} onClick={() => void cancel()}>
                  Cancel clone
                </Button>
              )}
              {job.project && (
                <Button
                  onClick={() => {
                    if (job.project) {
                      applyLocally({ t: "project.updated", project: job.project });
                      onCreated(job.project);
                      onJob(null);
                    }
                  }}
                >
                  Open project
                </Button>
              )}
              {job.taskId && (
                <Button variant="outline" asChild>
                  <Link to={`/tasks/${job.taskId}`} onClick={onClose}>
                    Open explanation task
                  </Link>
                </Button>
              )}
              {["failed", "cancelled"].includes(job.state) && (
                <Button variant="ghost" onClick={() => onJob(null)}>
                  Clone another repository
                </Button>
              )}
            </>
          )}
        </>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Field id="clone-source" label="Repository URL">
            <Input
              id="clone-source"
              value={source}
              onChange={(event) => setSource(event.target.value)}
              placeholder="https://github.com/owner/repository.git"
              disabled={busy}
            />
          </Field>
          <Field id="clone-path" label="New folder">
            <Input
              id="clone-path"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder="/Users/you/code/repository"
              disabled={busy}
            />
          </Field>
          <div className="flex items-center gap-2">
            <Switch
              id="clone-explain"
              checked={explain}
              disabled={busy || agents.length === 0}
              onCheckedChange={(value) => {
                setExplain(value);
                if (!agentId) setAgentId(agents[0]?.id ?? "");
              }}
            />
            <label htmlFor="clone-explain" className="text-ui">
              Explain this repo
            </label>
          </div>
          {explain && (
            <AgentPicker
              id="clone-agent"
              label="Agent"
              agents={agents}
              value={agentId}
              onChange={setAgentId}
            />
          )}
          <Button type="submit" disabled={busy}>
            {busy ? "Starting…" : "Clone repository"}
          </Button>
        </form>
      )}
      {failure && (
        <div role="alert">
          <FailureMessage failure={failure} />
        </div>
      )}
    </div>
  );
}
