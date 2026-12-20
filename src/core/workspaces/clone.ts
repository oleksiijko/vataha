import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type CloneInput, type CloneJob, cloneCancelSchema, cloneInputSchema } from "@shared/clone";
import { newId } from "@shared/ids";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { requireRevision } from "../db/revision";
import { getAgent } from "../db/rows";
import { cloneAuth } from "../git/clone-auth";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { createProject, projectFolder } from "../tasks/projects";
import type { TaskRuntime } from "../tasks/types";
import { git } from "./git";

const CLONE_TIMEOUT_MS = 30 * 60_000;
const MAX_JOBS = 32;

/** Only recognised progress reaches the browser; git's stderr can contain credentials. */
export function cloneProgress(text: string): string | null {
  const matches = [
    ...text.matchAll(
      /(Receiving objects|Resolving deltas|Updating files|Counting objects|Compressing objects):\s+(\d{1,3})%/g,
    ),
  ];
  const last = matches.at(-1);
  return last ? `${last[1]}: ${Math.min(100, Number(last[2]))}%` : null;
}

export function createCloneService(deps: {
  db: Db;
  bus: Bus;
  dataDir: string;
  tasks: TaskRuntime;
}) {
  const jobs = new Map<
    string,
    { view: CloneJob; controller: AbortController; done: Promise<void> }
  >();
  function mustJob(id: string) {
    const job = jobs.get(id);
    if (!job)
      throw new HttpError(
        404,
        "This clone is no longer available. Check the destination folder before trying again.",
      );
    return job;
  }
  function start(input: CloneInput): CloneJob {
    if (input.explainAgentId && !getAgent(deps.db, input.explainAgentId))
      throw new HttpError(404, "Choose an available agent for the explanation.");
    if (
      [...jobs.values()].filter(
        (job) => job.view.state === "cloning" || job.view.state === "cancelling",
      ).length >= 3
    )
      throw new HttpError(409, "Three repositories are already cloning. Wait for one to finish.");
    const expanded = /^~[\\/]/.test(input.path) ? join(homedir(), input.path.slice(2)) : input.path;
    const parent = projectFolder(dirname(expanded), deps.dataDir);
    const path = join(parent, basename(expanded));
    // Exclusive creation: never clone over an existing folder, even an empty one.
    try {
      mkdirSync(path);
    } catch {
      throw new HttpError(
        409,
        "The destination already exists or cannot be created. Choose a new folder in a writable parent.",
      );
    }
    while (jobs.size >= MAX_JOBS) {
      const oldest = [...jobs].find(
        ([, job]) => !["cloning", "cancelling"].includes(job.view.state),
      );
      if (!oldest) break;
      jobs.delete(oldest[0]);
    }
    const job = {
      view: {
        id: newId(),
        revision: 0,
        path,
        state: "cloning",
        progress: "Connecting…",
        error: null,
        project: null,
        taskId: null,
      } as CloneJob,
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    jobs.set(job.view.id, job);
    const update = (patch: Partial<CloneJob>) => {
      job.view = { ...job.view, ...patch, revision: job.view.revision + 1 };
    };
    job.done = (async () => {
      try {
        const result = await git(
          parent,
          ["-c", "protocol.ext.allow=never", "clone", "--progress", "--", input.source, path],
          {
            GIT_SSH_COMMAND: "ssh -oBatchMode=yes",
            GIT_LFS_SKIP_SMUDGE: "1",
            ...cloneAuth(deps.db, input.source),
          },
          job.controller.signal,
          CLONE_TIMEOUT_MS,
          (text) => {
            const progress = cloneProgress(text);
            if (progress && progress !== job.view.progress) update({ progress });
          },
        );
        if (job.controller.signal.aborted) throw new Error("cancelled");
        if (result.exitCode !== 0) throw new Error("clone failed");
        const project = createProject(deps, { path, ...(input.name ? { name: input.name } : {}) });
        update({ project });
        if (input.explainAgentId) {
          const task = await deps.tasks.create({
            projectId: project.id,
            agentId: input.explainAgentId,
            title: "Explain this repo",
            prompt:
              "Explain this repository in plain language: what it does, its main folders, how to run it, and where to start reading. Do not change files.",
            isolation: "none",
            access: "read",
          });
          update({ taskId: task.id });
          await deps.tasks.start(task.id);
        }
        update({ state: "completed", progress: "Repository ready" });
      } catch {
        update({
          state: job.controller.signal.aborted ? "cancelled" : "failed",
          error: job.view.project
            ? "The repository was added, but the explanation did not start. Open the project and start a task there."
            : job.controller.signal.aborted
              ? "Clone cancelled. Any partial files remain in the destination folder; inspect them before removing it."
              : `Clone failed for ${new URL(input.source.startsWith("git@") ? `ssh://${input.source.replace(":", "/")}` : input.source).host || "the local repository"}. Check the repository URL and network. HTTPS clones need repository read access (GitLab: read_repository or api; Bitbucket: read:repository:bitbucket); SSH uses your SSH key. Any partial files remain in the destination folder.`,
        });
      }
    })();
    return job.view;
  }
  const routes: RouteModule = [
    {
      method: "POST",
      path: "/api/clones",
      handler: async ({ req }) => json(start(await readBody(req, cloneInputSchema)), 201),
    },
    {
      method: "GET",
      path: "/api/clones/:id",
      handler: ({ params }) => json(mustJob(params.id ?? "").view),
    },
    {
      method: "POST",
      path: "/api/clones/:id/cancel",
      handler: async ({ req, params }) => {
        const input = await readBody(req, cloneCancelSchema);
        const job = mustJob(params.id ?? "");
        requireRevision(job.view.revision, input.expectedRevision);
        if (job.view.state !== "cloning" || job.view.project)
          throw new HttpError(409, "The clone has already finished. Refresh its status.");
        job.view = { ...job.view, state: "cancelling", revision: job.view.revision + 1 };
        job.controller.abort();
        await job.done;
        return json(job.view);
      },
    },
  ];
  return {
    routes,
    async dispose() {
      for (const job of jobs.values()) if (job.view.state === "cloning") job.controller.abort();
      await Promise.all([...jobs.values()].map((job) => job.done));
    },
  };
}
