// A project's configuration (docs/ARCHITECTURE.md, section 19): one source at a time, never
// a merge. The source is the approved `.vataha/project.json` once the user approved one,
// otherwise the database (the projects row keeps the setup and check commands, project_config
// the rest). A new or changed file is never trusted by being there: it is ignored until the
// user approves its hash, and a review row set tells them what approving changes.

import {
  type ConfigDecision,
  type ConfigReview,
  type ConfigSource,
  DELETED_FILE_HASH,
  type Limits,
  type PermissionRule,
  type ProjectConfigInput,
  type ProjectConfigView,
  type ProjectFile,
  type ProjectFileState,
  type ProjectSettings,
  projectFileSchema,
  type RulesView,
} from "@shared/config";
import type { Project } from "@shared/contracts";
import { DEFAULT_LIMITS } from "@shared/limits";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { getProject, listProjects } from "../db/rows";
import { requireRevision } from "../http/revision";
import { HttpError } from "../http/server";
import { ruleProblem } from "../policy/policy";
import {
  defaultSettings,
  type FileOnDisk,
  parseProjectFile,
  projectFilePath,
  readProjectFile,
  reviewChanges,
  reviewPolicy,
  serializeProjectFile,
  settingsOf,
  writeProjectFile,
} from "./project-file";

export interface ProjectConfigService {
  /** What the core uses for a project. Never throws: on a failure it logs and uses defaults. */
  settingsFor(project: Project): ProjectSettings;
  /** The single lookup for limits; defaults for an unknown project. */
  limitsFor(projectId: string): Limits;
  rulesFor(projectId: string): PermissionRule[];
  view(projectId: string): ProjectConfigView;
  /** Replaces everything but the rules, in the current source. */
  putConfig(
    projectId: string,
    input: ProjectConfigInput,
    expectedRevision: number,
  ): ProjectConfigView;
  rulesView(projectId: string): RulesView;
  putRules(projectId: string, rules: PermissionRule[], expectedRevision: number): RulesView;
  /** Approves or dismisses the candidate hash against the reviewed configuration revision. */
  decide(projectId: string, decision: ConfigDecision): ProjectConfigView;
  /** "Save to repository": writes the database configuration into a new project file. */
  saveToRepository(projectId: string, expectedRevision: number): ProjectConfigView;
  /** Every project file waiting for the user, for the Inbox. */
  reviews(): ConfigReview[];
  /** Why the project row's commands may not be edited now (the file holds them), or null. */
  commandsLocked(projectId: string): string | null;
  /** Called after a project's effective settings may have changed. */
  onChange(listener: (projectId: string) => void): () => void;
}

interface Row {
  revision: number;
  /** The database source, without the commands (they live on the projects row). */
  settings: ProjectFile;
  approvedHash: string | null;
  approvedFile: ProjectFile | null;
  dismissedHash: string | null;
  seenHash: string | null;
}

interface RawRow {
  revision: number;
  settings: string;
  approved_hash: string | null;
  approved_file: string | null;
  dismissed_hash: string | null;
  seen_hash: string | null;
}

interface State {
  project: Project;
  row: Row;
  disk: FileOnDisk;
  fileState: ProjectFileState;
  source: ConfigSource;
  stored: ProjectFile;
  effective: ProjectSettings;
  /** The file version waiting for a decision; `deleted` when the approved file is gone. */
  pending: {
    hash: string;
    file: ProjectFile | null;
    problem: string | null;
    deleted: boolean;
  } | null;
  /** The database configuration, which takes over once a deletion is confirmed. */
  database: ProjectFile;
}

const conflict = (message: string) => new HttpError(409, message);

/** Stored JSON that no longer fits the schema (a cap was lowered) is logged and ignored. */
function parseStored(text: string | null, what: string): ProjectFile | null {
  if (text === null) return null;
  try {
    const parsed = projectFileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    console.error(`[config] ignoring ${what}: it no longer matches the schema`);
  } catch {
    console.error(`[config] ignoring ${what}: not JSON`);
  }
  return null;
}

const commandsOf = (project: Project): ProjectFile => ({
  ...(project.setupCommand !== null ? { setupCommand: project.setupCommand } : {}),
  ...(project.checkCommand !== null ? { checkCommand: project.checkCommand } : {}),
});

const withoutCommands = ({ setupCommand: _s, checkCommand: _c, ...rest }: ProjectFile) => rest;

export function createProjectConfig(deps: { db: Db; bus: Bus }): ProjectConfigService {
  const { db, bus } = deps;
  const listeners = new Set<(projectId: string) => void>();

  const mustProject = (projectId: string): Project => {
    const project = getProject(db, projectId);
    if (!project) throw new HttpError(404, "No such project.");
    return project;
  };

  function readRow(projectId: string): Row {
    const raw = db
      .query<RawRow, [string]>(
        "SELECT revision, settings, approved_hash, approved_file, dismissed_hash, seen_hash FROM project_config WHERE project_id = ?1",
      )
      .get(projectId);
    return {
      revision: raw?.revision ?? 0,
      settings: parseStored(raw?.settings ?? null, `the settings of project ${projectId}`) ?? {},
      approvedHash: raw?.approved_hash ?? null,
      approvedFile: parseStored(raw?.approved_file ?? null, `the approved file of ${projectId}`),
      dismissedHash: raw?.dismissed_hash ?? null,
      seenHash: raw?.seen_hash ?? null,
    };
  }

  function writeRow(projectId: string, row: Row): void {
    db.query(
      `INSERT INTO project_config (project_id, settings, approved_hash, approved_file, dismissed_hash, seen_hash, updated_at, revision)
       VALUES ($id, $settings, $approved_hash, $approved_file, $dismissed_hash, $seen_hash, $at, 1)
       ON CONFLICT (project_id) DO UPDATE SET settings = excluded.settings,
         approved_hash = excluded.approved_hash, approved_file = excluded.approved_file,
         dismissed_hash = excluded.dismissed_hash, seen_hash = excluded.seen_hash,
         updated_at = excluded.updated_at, revision = project_config.revision + 1`,
    ).run({
      id: projectId,
      settings: JSON.stringify(withoutCommands(row.settings)),
      approved_hash: row.approvedHash,
      approved_file: row.approvedFile ? JSON.stringify(row.approvedFile) : null,
      dismissed_hash: row.dismissedHash,
      seen_hash: row.seenHash,
      at: Date.now(),
    });
  }

  function changed(projectId: string): void {
    const project = getProject(db, projectId);
    if (project) bus.emit("project.updated", { project });
    for (const listener of listeners) {
      try {
        listener(projectId);
      } catch (error) {
        console.error("[config] a change listener failed:", error);
      }
    }
  }

  function stateOf(project: Project): State {
    let row = readRow(project.id);
    const disk = readProjectFile(project);
    const database: ProjectFile = { ...row.settings, ...commandsOf(project) };
    let fileState: ProjectFileState = "missing";
    let source: ConfigSource = "database";
    let stored = database;
    let pending: State["pending"] = null;
    if (disk.state === "present") {
      if (disk.hash === row.approvedHash && disk.file) {
        fileState = "approved";
        source = "file";
        stored = disk.file;
        // The file is back: a later deletion is asked about again.
        if (row.dismissedHash === DELETED_FILE_HASH) {
          writeRow(project.id, { ...row, dismissedHash: null });
          row = readRow(project.id);
        }
      } else {
        const dismissed = disk.hash === row.dismissedHash;
        fileState = dismissed ? "dismissed" : disk.file ? "pending" : "invalid";
        // The version approved last stays in force until the new one is approved.
        if (row.approvedFile) {
          source = "file";
          stored = row.approvedFile;
        }
        if (!dismissed) {
          pending = { hash: disk.hash, file: disk.file, problem: disk.problem, deleted: false };
        }
      }
    } else if (row.approvedFile) {
      // A deleted approved file is a change like any other: its version stays in force
      // until the user confirms the deletion.
      fileState = "deleted";
      source = "file";
      stored = row.approvedFile;
      if (row.dismissedHash !== DELETED_FILE_HASH) {
        pending = { hash: DELETED_FILE_HASH, file: null, problem: null, deleted: true };
      }
    }
    if (pending && pending.hash !== row.seenHash) {
      // Announced once per version, so the Inbox learns about it without a poll.
      writeRow(project.id, { ...row, seenHash: pending.hash });
      row = readRow(project.id);
      bus.emit("project.updated", { project });
    }
    return {
      project,
      row,
      disk,
      fileState,
      source,
      stored,
      effective: settingsOf(stored),
      pending,
      database,
    };
  }

  function reviewOf(state: State): ConfigReview | null {
    const { pending, project } = state;
    if (!pending) return null;
    const next = pending.deleted
      ? settingsOf(state.database)
      : pending.file
        ? settingsOf(pending.file)
        : null;
    return {
      projectId: project.id,
      projectName: project.name,
      path: projectFilePath(project),
      hash: pending.hash,
      baselineRevision: state.row.revision,
      deleted: pending.deleted,
      summary: next ? reviewPolicy(state.effective.rules, next.rules) : null,
      changes: next ? reviewChanges(state.effective, next) : [],
      problem: pending.problem,
    };
  }

  function viewOf(state: State): ProjectConfigView {
    return {
      projectId: state.project.id,
      revision: state.row.revision,
      source: state.source,
      stored: state.stored,
      effective: state.effective,
      file: {
        path: projectFilePath(state.project),
        state: state.fileState,
        hash: state.disk.state === "present" ? state.disk.hash : null,
      },
      review: reviewOf(state),
    };
  }

  /** Writes the next configuration into the current source. */
  function store(state: State, next: ProjectFile): void {
    const { project, row } = state;
    if (state.source === "database") {
      transaction(db, () => {
        db.query("UPDATE projects SET setup_command = ?2, check_command = ?3 WHERE id = ?1").run(
          project.id,
          next.setupCommand ?? null,
          next.checkCommand ?? null,
        );
        writeRow(project.id, { ...row, settings: withoutCommands(next) });
      });
    } else {
      if (state.fileState === "deleted") {
        throw conflict(
          "The project file was deleted. Confirm the deletion in the Inbox, or save the configuration to the repository again.",
        );
      }
      if (state.fileState !== "approved") {
        throw conflict(
          "The project file on disk is not the version you approved. Review it, or edit the file itself.",
        );
      }
      const checked = parseProjectFile(next);
      if (!checked.ok) throw new HttpError(400, checked.problem);
      const hash = writeFileOrFail(project, checked.file);
      writeRow(project.id, {
        ...row,
        approvedHash: hash,
        approvedFile: checked.file,
        dismissedHash: null,
        seenHash: hash,
      });
    }
    changed(project.id);
  }

  function writeFileOrFail(project: Project, file: ProjectFile): string {
    try {
      return writeProjectFile(project, serializeProjectFile(file));
    } catch (error) {
      throw new HttpError(
        500,
        `The project file could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const service: ProjectConfigService = {
    settingsFor(project) {
      try {
        return stateOf(project).effective;
      } catch (error) {
        console.error(`[config] the configuration of ${project.id} could not be read:`, error);
        return defaultSettings(project);
      }
    },

    limitsFor(projectId) {
      const project = getProject(db, projectId);
      return project ? service.settingsFor(project).limits : { ...DEFAULT_LIMITS };
    },

    rulesFor(projectId) {
      const project = getProject(db, projectId);
      return project ? service.settingsFor(project).rules : [];
    },

    view: (projectId) => viewOf(stateOf(mustProject(projectId))),

    putConfig(projectId, input, expectedRevision) {
      transaction(db, () => {
        const state = stateOf(mustProject(projectId));
        requireRevision(state.row.revision, expectedRevision);
        store(state, { ...input, ...(state.stored.rules ? { rules: state.stored.rules } : {}) });
      });
      return service.view(projectId);
    },

    rulesView(projectId) {
      const state = stateOf(mustProject(projectId));
      return {
        projectId,
        revision: state.row.revision,
        source: state.source,
        rules: state.effective.rules,
      };
    },

    putRules(projectId, rules, expectedRevision) {
      transaction(db, () => {
        const state = stateOf(mustProject(projectId));
        requireRevision(state.row.revision, expectedRevision);
        for (const [i, rule] of rules.entries()) {
          const problem = ruleProblem(rule);
          if (problem) throw new HttpError(400, `Rule ${i + 1}: ${problem}`);
        }
        const { rules: _old, ...rest } = state.stored;
        store(state, rules.length > 0 ? { ...rest, rules } : rest);
      });
      return service.rulesView(projectId);
    },

    decide(projectId, { hash, decision, expectedRevision }) {
      return transaction(db, () => {
        const state = stateOf(mustProject(projectId));
        if (state.fileState === "deleted" && hash === DELETED_FILE_HASH) {
          requireRevision(state.row.revision, expectedRevision);
          writeRow(
            projectId,
            decision === "approve"
              ? {
                  ...state.row,
                  approvedHash: null,
                  approvedFile: null,
                  dismissedHash: null,
                  seenHash: null,
                }
              : { ...state.row, dismissedHash: hash, seenHash: hash },
          );
          changed(projectId);
          return service.view(projectId);
        }
        if (state.disk.state !== "present" || state.disk.hash !== hash) {
          throw conflict("The project file changed since this review. Look at the new version.");
        }
        requireRevision(state.row.revision, expectedRevision);
        if (decision === "approve") {
          if (!state.disk.file) {
            throw conflict(
              `This file cannot be approved: ${state.disk.problem ?? "it is invalid"}`,
            );
          }
          writeRow(projectId, {
            ...state.row,
            approvedHash: hash,
            approvedFile: state.disk.file,
            dismissedHash: null,
            seenHash: hash,
          });
        } else {
          writeRow(projectId, { ...state.row, dismissedHash: hash, seenHash: hash });
        }
        changed(projectId);
        return service.view(projectId);
      });
    },

    saveToRepository(projectId, expectedRevision) {
      transaction(db, () => {
        const state = stateOf(mustProject(projectId));
        requireRevision(state.row.revision, expectedRevision);
        if (state.disk.state === "present") {
          throw conflict("The project already has a .vataha/project.json.");
        }
        const hash = writeFileOrFail(state.project, state.stored);
        writeRow(projectId, {
          ...state.row,
          approvedHash: hash,
          approvedFile: state.stored,
          dismissedHash: null,
          seenHash: hash,
        });
        changed(projectId);
      });
      return service.view(projectId);
    },

    reviews() {
      const reviews: ConfigReview[] = [];
      for (const project of listProjects(db)) {
        try {
          const review = reviewOf(stateOf(project));
          if (review) reviews.push(review);
        } catch (error) {
          console.error(`[config] the project file of ${project.id} could not be checked:`, error);
        }
      }
      return reviews;
    },

    commandsLocked(projectId) {
      const project = getProject(db, projectId);
      if (!project || stateOf(project).source !== "file") return null;
      return "The setup and check commands come from .vataha/project.json. Change them in the project's configuration.";
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return service;
}
