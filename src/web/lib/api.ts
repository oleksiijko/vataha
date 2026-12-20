import { type CloneInput, cloneJobSchema } from "@shared/clone";
import {
  referenceFilesSchema,
  referenceResultSchema,
  type SavedMessageAction,
  savedMessagesSchema,
  type TaskMessage,
} from "@shared/composer";
import {
  commandsSchema,
  type SavedPrompt,
  savedPromptSchema,
  sentHistorySchema,
  uploadedFileSchema,
} from "@shared/composer-tools";
import {
  type ConfigDecision,
  configReviewSchema,
  type ExportSelection,
  exportDocumentSchema,
  type ImportRequest,
  importResultSchema,
  type ProjectConfigInput,
  type ProjectConfigView,
  projectConfigViewSchema,
  type RulesInput,
  rulesViewSchema,
} from "@shared/config";
import {
  type AddRoomMember,
  type AdoptAssemblyBranch,
  type AdvisorDays,
  type AgentPatch,
  type ApproveAssemblyPart,
  type ApproveGate,
  type AssemblyPartPatch,
  type AssemblyPatch,
  adoptAssemblyBranchSchema,
  advisorViewSchema,
  agentRecordSchema,
  agentSchema,
  applyTipResultSchema,
  assemblySchema,
  branchesSchema,
  browserSessionSchema,
  type ConnectionPatch,
  type CustomEngineInput,
  changesSchema,
  discoveredSkillsSchema,
  dismissTipResultSchema,
  type EngineAccountPatch,
  type EngineDriverInput,
  engineSchema,
  errorBodySchema,
  type FinishAssembly,
  type FlowPatch,
  type FlowRunListQuery,
  finishPreviewSchema,
  flowReplayPageSchema,
  flowRunListSchema,
  flowRunSchema,
  flowRunViewSchema,
  flowSchema,
  type GitHubTokenInput,
  githubAuthSchema,
  gitRefreshSchema,
  healthSchema,
  itemContextSchema,
  itemsPageSchema,
  landingsPageSchema,
  type NewAgent,
  type NewAssembly,
  type NewConnection,
  type NewEngineAccount,
  type NewFlow,
  type NewProject,
  type NewPullRequest,
  type NewRoom,
  type NewTask,
  noContentSchema,
  type noteInputSchema,
  type notePatchSchema,
  noteViewSchema,
  okSchema,
  type PauseFlow,
  type PauseRoom,
  type PermissionAnswer,
  type PickFlow,
  type PostRoomMessage,
  type ProjectPatch,
  type ProposalAnswer,
  projectSchema,
  proposalItemSchema,
  proposalOutcomeSchema,
  publicConnectionSchema,
  pullRequestDraftSchema,
  type QuestionAnswer,
  type RefreshTaskLaunch,
  type RequestChanges,
  type RunFlow,
  roomMessageSchema,
  roomMessagesPageSchema,
  roomWithMembersSchema,
  type SendMessage,
  type SettingValue,
  settingsViewSchema,
  setupViewSchema,
  stateSchema,
  type TaskPatch,
  taskReadStateSchema,
  taskSchema,
  taskSearchPageSchema,
  type UnsavedWork,
  type UpdateAssemblyBase,
  unsavedWorkSchema,
} from "@shared/contracts";
import { type HostingSave, hostingConnectionsSchema } from "@shared/git-hosting";
import { autostartStatusSchema } from "@shared/install";
import { issueImportSchema } from "@shared/issue";
import { FLOW_REPLAY_PAGE_MAX } from "@shared/limits";
import { databaseStatsSchema } from "@shared/maintenance";
import { type PullReply, postedReplySchema, pullFeedbackSchema } from "@shared/pull-feedback";
import { type WorktreeAction, worktreeSchema } from "@shared/worktrees";
import { z } from "zod";

const TOKEN_IN_HASH = /(?:^#|&)token=([0-9a-f]{64})(?:&|$)/;

let token: string | null = null;

/** Scrub old CLI links before rendering. New tabs keep credentials only in memory. */
export function initToken(): void {
  token = TOKEN_IN_HASH.exec(window.location.hash)?.[1] ?? null;
  if (token) {
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
  }
  try {
    sessionStorage.removeItem("vataha.token");
  } catch {
    // Browsing with storage disabled needs no migration.
  }
}

export const getToken = () => token;

export async function openBrowserSession(): Promise<string> {
  const session = await request("POST", "/api/browser-session", browserSessionSchema, {
    body: {},
    signal: AbortSignal.timeout(8_000),
  });
  token = session.token;
  return token;
}

/** A failed request. `status` is 0 when the core could not be reached at all. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    message: string,
    /** The parsed error body, for routes whose errors carry more than `error`. */
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

/** What deleting a task would lose, when `api.tasks.remove` was refused for that reason. */
export function unsavedWorkOf(error: unknown): UnsavedWork | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const parsed = unsavedWorkSchema.safeParse(error.body);
  return parsed.success ? parsed.data : null;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Calls the core with the token and parses the answer with `schema`. */
export async function request<S extends z.ZodType>(
  method: Method,
  path: string,
  schema: S,
  options: { body?: unknown; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const headers = new Headers({ Accept: "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const init: RequestInit = { method, headers };
  if (options.signal) init.signal = options.signal;
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  let text: string;
  try {
    response = await fetch(path, init);
    text = await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "Can't reach Vataha. Check that it is still running in your terminal.");
  }

  let data: unknown;
  try {
    data = text === "" ? null : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const body = errorBodySchema.safeParse(data);
    throw new ApiError(
      response.status,
      body.success ? body.data.error : `Vataha answered ${response.status} ${response.statusText}`,
      data ?? null,
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.error(`[api] ${method} ${path} returned an unexpected shape`, parsed.error);
    throw new ApiError(response.status, `Vataha sent an answer this page does not understand.`);
  }
  return parsed.data;
}

// ─── Routes (docs/ARCHITECTURE.md, section 12) ───────────────────────────────────────────
//
// Every function resolves to what the core answers, parsed with the shared schema: reads and
// creates the resource, task and room actions the resource afterwards, deletes `null` (204).
// The same change also arrives as a live frame, which is what the store shows. Every
// function takes an optional AbortSignal last.

const id = (value: string) => encodeURIComponent(value);
const pageQuery = (page: { before?: number; limit?: number }) => {
  const params = new URLSearchParams();
  if (page.before !== undefined) params.set("before", String(page.before));
  if (page.limit !== undefined) params.set("limit", String(page.limit));
  const query = params.toString();
  return query ? `?${query}` : "";
};
const taskAction = (taskId: string, action: string, body?: unknown) =>
  request("POST", `/api/tasks/${id(taskId)}/${action}`, taskSchema, { body });
const roomAction = (roomId: string, action: string, body?: unknown) =>
  request("POST", `/api/rooms/${id(roomId)}/${action}`, roomWithMembersSchema, { body });
export const api = {
  prompts: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/prompts", z.array(savedPromptSchema), { signal }),
    create: (body: { title: string; text: string }) =>
      request("POST", "/api/prompts", savedPromptSchema, { body }),
    update: (prompt: SavedPrompt) =>
      request("PATCH", `/api/prompts/${id(prompt.id)}`, z.array(savedPromptSchema), {
        body: { title: prompt.title, text: prompt.text, expectedRevision: prompt.revision },
      }),
    remove: (prompt: SavedPrompt) =>
      request("DELETE", `/api/prompts/${id(prompt.id)}`, noContentSchema, {
        body: { expectedRevision: prompt.revision },
      }),
  },
  composer: {
    commands: (taskId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/commands`, commandsSchema, { signal }),
    history: (taskId: string, before?: number, signal?: AbortSignal) =>
      request(
        "GET",
        `/api/tasks/${id(taskId)}/sent-history?limit=30${before ? `&before=${before}` : ""}`,
        sentHistorySchema,
        { signal },
      ),
    upload: (taskId: string, body: { name: string; data: string; expectedRevision: number }) =>
      request("POST", `/api/tasks/${id(taskId)}/attachments`, uploadedFileSchema, { body }),
    reveal: (taskId: string, path: string) =>
      request("POST", `/api/tasks/${id(taskId)}/reveal-file`, okSchema, { body: { path } }),
  },
  sharing: {
    export: (body: ExportSelection, signal?: AbortSignal) =>
      request("POST", "/api/export", exportDocumentSchema, { body, signal }),
    import: (body: ImportRequest, signal?: AbortSignal) =>
      request("POST", "/api/import", importResultSchema, { body, signal }),
  },
  health: (signal?: AbortSignal) => request("GET", "/api/health", healthSchema, { signal }),
  state: (signal?: AbortSignal) => request("GET", "/api/state", stateSchema, { signal }),

  assemblies: {
    get: (assemblyId: string, signal?: AbortSignal) =>
      request("GET", `/api/assemblies/${id(assemblyId)}`, assemblySchema, { signal }),
    create: (body: NewAssembly) => request("POST", "/api/assemblies", assemblySchema, { body }),
    update: (assemblyId: string, body: AssemblyPatch) =>
      request("PATCH", `/api/assemblies/${id(assemblyId)}`, assemblySchema, { body }),
    landings: (
      assemblyId: string,
      page: { before?: number; limit?: number } = {},
      signal?: AbortSignal,
    ) =>
      request(
        "GET",
        `/api/assemblies/${id(assemblyId)}/landings${pageQuery(page)}`,
        landingsPageSchema,
        { signal },
      ),
    updateBase: (assemblyId: string, body: UpdateAssemblyBase) =>
      request("POST", `/api/assemblies/${id(assemblyId)}/update-base`, assemblySchema, { body }),
    previewFinish: (assemblyId: string, signal?: AbortSignal) =>
      request("GET", `/api/assemblies/${id(assemblyId)}/finish`, finishPreviewSchema, { signal }),
    finish: (assemblyId: string, body: FinishAssembly) =>
      request(
        "POST",
        `/api/assemblies/${id(assemblyId)}/finish`,
        z.union([assemblySchema, taskSchema]),
        { body },
      ),
    partAction: (
      assemblyId: string,
      partId: string,
      action: "land" | "reland" | "start-anyway",
      body: UpdateAssemblyBase,
    ) =>
      request(
        "POST",
        `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}/${action}`,
        assemblySchema,
        { body },
      ),
    previewAdoptBranch: (assemblyId: string, partId: string) =>
      request(
        "GET",
        `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}/adopt-branch`,
        adoptAssemblyBranchSchema,
      ),
    adoptBranch: (assemblyId: string, partId: string, body: AdoptAssemblyBranch) =>
      request(
        "POST",
        `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}/adopt-branch`,
        assemblySchema,
        { body },
      ),
    excludePart: (
      assemblyId: string,
      partId: string,
      body: Pick<AssemblyPatch, "expectedRevision">,
    ) =>
      request(
        "POST",
        `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}/exclude`,
        assemblySchema,
        { body },
      ),
    approvePart: (assemblyId: string, partId: string, body: ApproveAssemblyPart) =>
      request(
        "POST",
        `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}/approve`,
        assemblySchema,
        { body },
      ),
    updatePart: (assemblyId: string, partId: string, body: AssemblyPartPatch) =>
      request("PATCH", `/api/assemblies/${id(assemblyId)}/parts/${id(partId)}`, assemblySchema, {
        body,
      }),
  },

  clones: {
    start: (body: CloneInput) => request("POST", "/api/clones", cloneJobSchema, { body }),
    get: (jobId: string, signal?: AbortSignal) =>
      request("GET", `/api/clones/${id(jobId)}`, cloneJobSchema, { signal }),
    cancel: (jobId: string, expectedRevision: number) =>
      request("POST", `/api/clones/${id(jobId)}/cancel`, cloneJobSchema, {
        body: { expectedRevision },
      }),
  },
  worktrees: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/worktrees", z.array(worktreeSchema), { signal }),
    remove: (body: WorktreeAction) =>
      request("POST", "/api/worktrees/remove", noContentSchema, { body }),
    reveal: (body: WorktreeAction) =>
      request("POST", "/api/worktrees/reveal", noContentSchema, { body }),
  },
  projects: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/projects", z.array(projectSchema), { signal }),
    create: (body: NewProject) => request("POST", "/api/projects", projectSchema, { body }),
    update: (projectId: string, body: ProjectPatch) =>
      request("PATCH", `/api/projects/${id(projectId)}`, projectSchema, { body }),
    remove: (projectId: string) =>
      request("DELETE", `/api/projects/${id(projectId)}`, noContentSchema),
    branches: (projectId: string, signal?: AbortSignal) =>
      request("GET", `/api/projects/${id(projectId)}/branches`, branchesSchema, { signal }),
  },

  config: {
    get: (projectId: string, signal?: AbortSignal) =>
      request("GET", `/api/projects/${id(projectId)}/config`, projectConfigViewSchema, { signal }),
    /** Keep the configuration the form opened; the core refuses a stale revision atomically. */
    update: (base: ProjectConfigView, patch: ProjectConfigInput) => {
      const { rules: _rules, ...stored } = base.stored;
      const projectId = base.projectId;
      return request("PUT", `/api/projects/${id(projectId)}/config`, projectConfigViewSchema, {
        body: {
          ...stored,
          ...patch,
          expectedRevision: base.revision,
          ...(patch.limits ? { limits: { ...stored.limits, ...patch.limits } } : {}),
        },
      });
    },
    decide: (projectId: string, body: ConfigDecision) =>
      request("POST", `/api/projects/${id(projectId)}/config/approve`, projectConfigViewSchema, {
        body,
      }),
    saveToRepository: (projectId: string, expectedRevision: number) =>
      request("POST", `/api/projects/${id(projectId)}/config/save`, projectConfigViewSchema, {
        body: { expectedRevision },
      }),
    reviews: (signal?: AbortSignal) =>
      request("GET", "/api/config/reviews", z.array(configReviewSchema), { signal }),
    rules: (projectId: string, signal?: AbortSignal) =>
      request("GET", `/api/projects/${id(projectId)}/rules`, rulesViewSchema, { signal }),
    saveRules: (projectId: string, body: RulesInput) =>
      request("PUT", `/api/projects/${id(projectId)}/rules`, rulesViewSchema, { body }),
  },

  notes: {
    list: (projectId: string, query = "", signal?: AbortSignal) =>
      request(
        "GET",
        `/api/projects/${id(projectId)}/notes${query ? `?query=${encodeURIComponent(query)}` : ""}`,
        z.array(noteViewSchema),
        { signal },
      ),
    /** Create-only: a duplicate title is a 409. */
    create: (projectId: string, body: z.input<typeof noteInputSchema>) =>
      request("POST", `/api/projects/${id(projectId)}/notes`, noteViewSchema, { body }),
    update: (noteId: string, body: z.input<typeof notePatchSchema>) =>
      request("PATCH", `/api/notes/${id(noteId)}`, noteViewSchema, { body }),
    remove: (noteId: string, expectedRevision: number) =>
      request("DELETE", `/api/notes/${id(noteId)}`, noContentSchema, {
        body: { expectedRevision },
      }),
  },

  engines: {
    setEnabled: (engineId: string, enabled: boolean, expectedRevision: number) =>
      request("PUT", `/api/engines/${id(engineId)}/enabled`, engineSchema, {
        body: { enabled, expectedRevision },
      }),
    downloadAdapter: (engineId: string) =>
      request("POST", `/api/engines/${id(engineId)}/adapter`, engineSchema),
    skills: (engineId: string, projectId?: string, signal?: AbortSignal) =>
      request(
        "GET",
        `/api/engines/${id(engineId)}/skills${projectId ? `?projectId=${id(projectId)}` : ""}`,
        discoveredSkillsSchema,
        { signal },
      ),
    list: (signal?: AbortSignal) =>
      request("GET", "/api/engines", z.array(engineSchema), { signal }),
    /** Runs detection again, for one engine or all; answers the whole engine list. */
    refresh: (engineId?: string) =>
      request(
        "POST",
        `/api/engines/refresh${engineId ? `?engineId=${id(engineId)}` : ""}`,
        z.array(engineSchema),
      ),
    addCustom: (body: CustomEngineInput) =>
      request("POST", "/api/engines/custom", engineSchema, { body }),
    removeCustom: (engineId: string, expectedRevision: number) =>
      request("DELETE", `/api/engines/custom/${id(engineId)}`, noContentSchema, {
        body: { expectedRevision },
      }),
    refreshModels: (engineId: string) =>
      request("POST", `/api/engines/${id(engineId)}/models/refresh`, engineSchema),
    addAccount: (body: NewEngineAccount) =>
      request("POST", "/api/engines/accounts", engineSchema, { body }),
    updateAccount: (engineId: string, body: EngineAccountPatch) =>
      request("PATCH", `/api/engines/accounts/${id(engineId)}`, engineSchema, { body }),
    removeAccount: (engineId: string, expectedRevision: number) =>
      request("DELETE", `/api/engines/accounts/${id(engineId)}`, noContentSchema, {
        body: { expectedRevision },
      }),
    /** Picks how Vataha runs the engine; only for one of `engine.drivers`. Answers the engine. */
    setDriver: (engineId: string, body: EngineDriverInput) =>
      request("PUT", `/api/engines/${id(engineId)}/driver`, engineSchema, { body }),
  },

  agents: {
    list: (signal?: AbortSignal) => request("GET", "/api/agents", z.array(agentSchema), { signal }),
    create: (body: NewAgent) => request("POST", "/api/agents", agentSchema, { body }),
    update: (agentId: string, body: AgentPatch) =>
      request("PATCH", `/api/agents/${id(agentId)}`, agentSchema, { body }),
    remove: (agentId: string, expectedRevision: number) =>
      request("DELETE", `/api/agents/${id(agentId)}`, noContentSchema, {
        body: { expectedRevision },
      }),
  },

  tasks: {
    cancelAutoResume: (taskId: string, expectedRevision: number) =>
      request("POST", `/api/tasks/${id(taskId)}/auto-resume/cancel`, taskSchema, {
        body: { expectedRevision },
      }),
    importIssue: (projectId: string, url: string, expectedRevision: number) =>
      request("POST", "/api/issues/import", issueImportSchema, {
        body: { projectId, url, expectedRevision },
      }),
    savedMessages: (taskId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/saved-messages`, savedMessagesSchema, { signal }),
    writeSavedMessage: (taskId: string, body: SavedMessageAction) =>
      request("POST", `/api/tasks/${id(taskId)}/saved-messages`, savedMessagesSchema, { body }),
    referenceFiles: (taskId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/reference-files`, referenceFilesSchema, { signal }),
    checkReferences: (taskId: string, paths: string[], signal?: AbortSignal) =>
      request("POST", `/api/tasks/${id(taskId)}/reference-check`, referenceResultSchema, {
        body: { paths },
        signal,
      }),
    search: (taskId: string, query: string, before: number | undefined, signal?: AbortSignal) => {
      const params = new URLSearchParams({ query });
      if (before !== undefined) params.set("before", String(before));
      return request("GET", `/api/tasks/${id(taskId)}/search?${params}`, taskSearchPageSchema, {
        signal,
      });
    },
    context: (taskId: string, itemId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/items/${id(itemId)}/context`, itemContextSchema, {
        signal,
      }),
    list: (signal?: AbortSignal) => request("GET", "/api/tasks", z.array(taskSchema), { signal }),
    create: (body: NewTask) => request("POST", "/api/tasks", taskSchema, { body }),
    update: (taskId: string, body: TaskPatch) =>
      request("PATCH", `/api/tasks/${id(taskId)}`, taskSchema, { body }),
    refreshLaunch: (taskId: string, body: RefreshTaskLaunch) => taskAction(taskId, "launch", body),
    /**
     * Without `force` the core refuses (409) to delete work that is not saved anywhere else;
     * `unsavedWorkOf(error)` says what it is.
     */
    remove: (taskId: string, options: { force?: boolean } = {}) =>
      request(
        "DELETE",
        `/api/tasks/${id(taskId)}${options.force ? "?force=true" : ""}`,
        noContentSchema,
      ),
    start: (taskId: string) => taskAction(taskId, "start"),
    stop: (taskId: string) => taskAction(taskId, "stop"),
    send: (taskId: string, body: TaskMessage) => taskAction(taskId, "send", body),
    markDone: (taskId: string, expectedRevision: number) =>
      taskAction(taskId, "done", { expectedRevision }),
    archive: (taskId: string) => taskAction(taskId, "archive"),
    restore: (taskId: string, expectedRevision: number) =>
      taskAction(taskId, "restore", { expectedRevision }),
    seen: (taskId: string, throughSeq: number, expectedRevision: number) =>
      request("POST", `/api/tasks/${id(taskId)}/seen`, taskReadStateSchema, {
        body: { throughSeq, expectedRevision },
      }),
    unread: (taskId: string, expectedRevision: number) =>
      request("POST", `/api/tasks/${id(taskId)}/unread`, taskReadStateSchema, {
        body: { expectedRevision },
      }),
    resume: (taskId: string) => taskAction(taskId, "continue"),
    items: (taskId: string, page: { before?: number; limit?: number } = {}, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/items${pageQuery(page)}`, itemsPageSchema, {
        signal,
      }),
    changes: (taskId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/changes`, changesSchema, { signal }),
    /** Reads git (and the pull request) again; `github` says why GitHub could not be read. */
    refreshGit: (taskId: string) =>
      request("POST", `/api/tasks/${id(taskId)}/git/refresh`, gitRefreshSchema),
    /** Asks the agent to commit, through the ordinary send path. */
    commit: (taskId: string) => taskAction(taskId, "commit"),
    push: (taskId: string) => taskAction(taskId, "push"),
    pullFeedback: (taskId: string, signal: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/pull-request/feedback`, pullFeedbackSchema, {
        signal,
      }),
    replyToReview: (taskId: string, body: PullReply) =>
      request("POST", `/api/tasks/${id(taskId)}/pull-request/reply`, postedReplySchema, { body }),
    pullRequestDraft: (taskId: string, signal?: AbortSignal) =>
      request("GET", `/api/tasks/${id(taskId)}/pull-request/draft`, pullRequestDraftSchema, {
        signal,
      }),
    openPullRequest: (taskId: string, body: NewPullRequest) =>
      taskAction(taskId, "pull-request", body),
  },

  /** The token is write-only: these answer where the next GitHub call takes one from. */
  hosting: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/git-hosting", hostingConnectionsSchema, { signal }),
    save: (body: HostingSave) =>
      request("PUT", "/api/git-hosting", hostingConnectionsSchema, { body }),
    forget: (host: string, expectedRevision: number) =>
      request("DELETE", "/api/git-hosting", hostingConnectionsSchema, {
        body: { host, expectedRevision },
      }),
  },
  github: {
    auth: (signal?: AbortSignal) => request("GET", "/api/github", githubAuthSchema, { signal }),
    saveToken: (body: GitHubTokenInput) =>
      request("PUT", "/api/github/token", githubAuthSchema, { body }),
    forgetToken: (expectedRevision: number) =>
      request("DELETE", "/api/github/token", noContentSchema, { body: { expectedRevision } }),
  },

  requests: {
    answerPermission: (requestId: string, body: PermissionAnswer) =>
      request("POST", `/api/permissions/${id(requestId)}/answer`, okSchema, { body }),
    answerQuestion: (requestId: string, body: QuestionAnswer) =>
      request("POST", `/api/questions/${id(requestId)}/answer`, okSchema, { body }),
    answerProposal: (proposalId: string, body: ProposalAnswer) =>
      request("POST", `/api/setup/proposals/${id(proposalId)}/answer`, proposalOutcomeSchema, {
        body,
      }),
  },

  rooms: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/rooms", z.array(roomWithMembersSchema), { signal }),
    create: (body: NewRoom) => request("POST", "/api/rooms", roomWithMembersSchema, { body }),
    messages: (
      roomId: string,
      page: { before?: number; limit?: number } = {},
      signal?: AbortSignal,
    ) =>
      request(
        "GET",
        `/api/rooms/${id(roomId)}/messages${pageQuery(page)}`,
        roomMessagesPageSchema,
        { signal },
      ),
    post: (roomId: string, body: PostRoomMessage) =>
      request("POST", `/api/rooms/${id(roomId)}/messages`, roomMessageSchema, { body }),
    removeMember: (roomId: string, taskId: string, expectedRevision: number) =>
      request("DELETE", `/api/rooms/${id(roomId)}/members/${id(taskId)}`, roomWithMembersSchema, {
        body: { expectedRevision },
      }),
    addMember: (roomId: string, body: AddRoomMember) => roomAction(roomId, "members", body),
    pause: (roomId: string, body: PauseRoom) => roomAction(roomId, "pause", body),
    resume: (roomId: string, expectedRevision: number) =>
      roomAction(roomId, "resume", { expectedRevision }),
  },

  flows: {
    list: (signal?: AbortSignal) => request("GET", "/api/flows", z.array(flowSchema), { signal }),
    create: (body: NewFlow) => request("POST", "/api/flows", flowSchema, { body }),
    update: (flowId: string, body: FlowPatch) =>
      request("PATCH", `/api/flows/${id(flowId)}`, flowSchema, { body }),
    remove: (flowId: string, expectedRevision: number) =>
      request("DELETE", `/api/flows/${id(flowId)}`, noContentSchema, {
        body: { expectedRevision },
      }),
    run: (flowId: string, body: RunFlow) =>
      request("POST", `/api/flows/${id(flowId)}/run`, flowRunSchema, { body }),
  },

  flowRuns: {
    list: (query: Partial<FlowRunListQuery> = {}, signal?: AbortSignal) => {
      const search = new URLSearchParams();
      if (query.flowId) search.set("flowId", query.flowId);
      if (query.taskId) search.set("taskId", query.taskId);
      if (query.before) search.set("before", query.before);
      if (query.limit) search.set("limit", String(query.limit));
      return request("GET", `/api/flow-runs?${search}`, flowRunListSchema, { signal });
    },
    replay: (runId: string, before?: string, signal?: AbortSignal) => {
      const search = new URLSearchParams({ limit: String(FLOW_REPLAY_PAGE_MAX) });
      if (before) search.set("before", before);
      return request("GET", `/api/flow-runs/${id(runId)}/replay?${search}`, flowReplayPageSchema, {
        signal,
      });
    },
    pick: (runId: string, body: PickFlow) =>
      request("POST", `/api/flow-runs/${id(runId)}/pick`, flowRunSchema, { body }),
    get: (runId: string, signal?: AbortSignal) =>
      request("GET", `/api/flow-runs/${id(runId)}`, flowRunViewSchema, { signal }),
    pause: (runId: string, body: PauseFlow) =>
      request("POST", `/api/flow-runs/${id(runId)}/pause`, flowRunSchema, { body }),
    requestChanges: (runId: string, body: RequestChanges) =>
      request("POST", `/api/flow-runs/${id(runId)}/request-changes`, flowRunSchema, { body }),
    approve: (runId: string, body: ApproveGate) =>
      request("POST", `/api/flow-runs/${id(runId)}/approve`, flowRunSchema, { body }),
    retry: (runId: string, expectedRevision: number) =>
      request("POST", `/api/flow-runs/${id(runId)}/retry`, flowRunSchema, {
        body: { expectedRevision },
      }),
    skip: (runId: string, expectedRevision: number) =>
      request("POST", `/api/flow-runs/${id(runId)}/skip`, flowRunSchema, {
        body: { expectedRevision },
      }),
    stop: (runId: string, expectedRevision: number) =>
      request("POST", `/api/flow-runs/${id(runId)}/stop`, flowRunSchema, {
        body: { expectedRevision },
      }),
  },

  setup: {
    proposals: (signal?: AbortSignal) =>
      request("GET", "/api/setup/proposals", z.array(proposalItemSchema), { signal }),
    get: (signal?: AbortSignal, before?: number) =>
      request(
        "GET",
        `/api/setup${before === undefined ? "" : `?before=${before}`}`,
        setupViewSchema,
        { signal },
      ),
    send: (body: SendMessage) => request("POST", "/api/setup/send", setupViewSchema, { body }),
    reset: () => request("POST", "/api/setup/reset", setupViewSchema),
  },

  connections: {
    list: (signal?: AbortSignal) =>
      request("GET", "/api/connections", z.array(publicConnectionSchema), { signal }),
    create: (body: NewConnection) =>
      request("POST", "/api/connections", publicConnectionSchema, { body }),
    update: (connectionId: string, body: ConnectionPatch) =>
      request("PATCH", `/api/connections/${id(connectionId)}`, publicConnectionSchema, { body }),
    remove: (connectionId: string) =>
      request("DELETE", `/api/connections/${id(connectionId)}`, noContentSchema),
  },

  autostart: {
    get: (signal?: AbortSignal) =>
      request("GET", "/api/autostart", autostartStatusSchema, { signal }),
    set: (enabled: boolean) =>
      request("PUT", "/api/autostart", autostartStatusSchema, { body: { enabled } }),
  },
  database: {
    stats: (signal?: AbortSignal) =>
      request("GET", "/api/db/stats", databaseStatsSchema, { signal }),
    compact: (expectedRevision: number) =>
      request("POST", "/api/db/compact", databaseStatsSchema, { body: { expectedRevision } }),
  },
  settings: {
    get: (signal?: AbortSignal) => request("GET", "/api/settings", settingsViewSchema, { signal }),
    set: (key: string, body: SettingValue) =>
      request("PUT", `/api/settings/${id(key)}`, settingsViewSchema, { body }),
  },

  advisor: {
    view: (projectId: string, days: AdvisorDays, signal?: AbortSignal) =>
      request("GET", `/api/advisor?projectId=${id(projectId)}&days=${days}`, advisorViewSchema, {
        signal,
      }),
    agents: (signal?: AbortSignal) =>
      request("GET", "/api/advisor/agents", z.array(agentRecordSchema), { signal }),
    apply: (tipId: string) =>
      request("POST", `/api/advisor/tips/${id(tipId)}/apply`, applyTipResultSchema),
    dismiss: (tipId: string) =>
      request("POST", `/api/advisor/tips/${id(tipId)}/dismiss`, dismissTipResultSchema),
  },
};

/** Authenticated file reads stay here; object URLs never contain an API credential. */
export async function readTaskFile(
  taskId: string,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`/api/tasks/${id(taskId)}/file?${new URLSearchParams({ path })}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "Could not read the file. Check that the app is running and try again.");
  }
  if (!response.ok)
    throw new ApiError(
      response.status,
      "This file is unavailable, too large, or outside the task's folders. Reveal it in its folder.",
    );
  return response.blob();
}
