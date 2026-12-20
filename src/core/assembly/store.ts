import {
  assemblyWorkspaceSchema,
  type Landing,
  landingProgressSchema,
  queuedAssemblyConsentSchema,
} from "@shared/contracts";
import type { z } from "zod";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  type AssemblyRecord,
  assemblyRecordToRow,
  getAssemblyRecord,
  insertRow,
  type LandingRow,
  landingFromRow,
  landingToRow,
  type PartRecord,
  type PartRow,
  partRecordFromRow,
  partRecordToRow,
} from "../db/rows";
import { HttpError } from "../http/server";

/** The worker's persisted state. JSON reads use the same parsers as the public read view. */
export function assemblyStore(db: Db) {
  const assembly = (id: string): AssemblyRecord => {
    const value = getAssemblyRecord(db, id);
    if (!value) throw new HttpError(404, "No such assembly.");
    return value;
  };
  const part = (id: string): PartRecord | null => {
    const row = db
      .query<PartRow, [string]>("SELECT * FROM assembly_parts WHERE task_id = ?1")
      .get(id);
    return row ? partRecordFromRow(row) : null;
  };
  const landing = (id: number): Landing => {
    const row = db.query<LandingRow, [number]>("SELECT * FROM landings WHERE id = ?1").get(id);
    if (!row) throw new HttpError(404, "No such landing.");
    return landingFromRow(row);
  };
  return {
    assembly,
    part,
    landing,
    baseConsent(id: number) {
      const row = db
        .query<{ consent: string }, [number]>(
          "SELECT consent FROM assembly_base_consents WHERE landing_id=?1",
        )
        .get(id);
      return row ? queuedAssemblyConsentSchema.parse(JSON.parse(row.consent)) : null;
    },
    saveBaseConsent(id: number, consent: z.infer<typeof queuedAssemblyConsentSchema>) {
      db.query(
        "INSERT OR REPLACE INTO assembly_base_consents (landing_id,consent) VALUES (?1,?2)",
      ).run(id, JSON.stringify(queuedAssemblyConsentSchema.parse(consent)));
    },
    workspace(id: string) {
      const row = db
        .query<
          { merging: string | null; check_outputs: string; start_requested: number },
          [string]
        >("SELECT merging,check_outputs,start_requested FROM assemblies WHERE task_id=?1")
        .get(id);
      if (!row) throw new HttpError(404, "No such assembly.");
      return assemblyWorkspaceSchema.parse({
        merging: row.merging,
        checkOutputs: JSON.parse(row.check_outputs),
        startRequested: row.start_requested === 1,
      });
    },
    saveWorkspace(id: string, value: z.infer<typeof assemblyWorkspaceSchema>) {
      db.query(
        "UPDATE assemblies SET merging=?2,check_outputs=?3,start_requested=?4 WHERE task_id=?1",
      ).run(id, value.merging, JSON.stringify(value.checkOutputs), value.startRequested ? 1 : 0);
    },
    progress(id: number) {
      const row = db
        .query<
          { checkStatus: string | null; finalizedAt: number | null; baseSha: string | null },
          [number]
        >(
          "SELECT check_status AS checkStatus,finalized_at AS finalizedAt,base_sha AS baseSha FROM landings WHERE id=?1",
        )
        .get(id);
      return landingProgressSchema.parse(row);
    },
    saveProgress(id: number, value: z.infer<typeof landingProgressSchema>) {
      db.query("UPDATE landings SET check_status=?2,finalized_at=?3,base_sha=?4 WHERE id=?1").run(
        id,
        value.checkStatus,
        value.finalizedAt,
        value.baseSha,
      );
    },
    unfinished(assemblyId: string): Landing[] {
      return db
        .query<LandingRow, [string]>(
          "SELECT * FROM landings WHERE assembly_id=?1 AND status='landed' AND finalized_at IS NULL ORDER BY id",
        )
        .all(assemblyId)
        .map(landingFromRow);
    },
    saveAssembly(id: string, patch: Partial<AssemblyRecord>, expectedRevision?: number) {
      return transaction(db, () => {
        const current = assembly(id);
        const next = {
          ...current,
          ...patch,
          revision: requireRevision(current.revision, expectedRevision ?? current.revision),
        };
        const row = assemblyRecordToRow(next);
        db.query(`UPDATE assemblies SET revision=$revision, verified_tip=$verified_tip, contract=$contract,
        contract_updated_at=$contract_updated_at, paused=$paused, checks_mode=$checks_mode,
        tip_check=$tip_check, removed_parts=$removed_parts, updated_at=$updated_at WHERE task_id=$task_id`).run(
          { ...row },
        );
        return next;
      });
    },
    savePart(id: string, patch: Partial<PartRecord>) {
      const current = part(id);
      if (!current) throw new HttpError(404, "No such part.");
      const next = { ...current, ...patch };
      const row = partRecordToRow(next);
      db.query(`UPDATE assembly_parts SET depends_on=$depends_on, landed_sha=$landed_sha,
        last_synced_tip=$last_synced_tip, check_outputs=$check_outputs, excluded=$excluded,
        attempts=$attempts, pending_commits=$pending_commits, commit_asked=$commit_asked,
        merging=$merging, approved_merges=$approved_merges, next_prompt_lines=$next_prompt_lines,
        contract_seen_at=$contract_seen_at WHERE task_id=$task_id`).run({ ...row });
      return next;
    },
    saveLanding(id: number, patch: Partial<Landing>) {
      return transaction(db, () => {
        const current = landing(id);
        const next = {
          ...current,
          ...patch,
          revision: requireRevision(current.revision, current.revision),
        };
        if (next.status !== "refused") next.refusalReason = null;
        else next.refusalReason ??= "other";
        const row = landingToRow(next);
        db.query(`UPDATE landings SET revision=$revision, assembly_id=$assembly_id, kind=$kind, part_id=$part_id,
        part_title=$part_title, status=$status, counted=$counted, tip_before=$tip_before,
        tip_after=$tip_after, part_head=$part_head, files=$files, conflict_files=$conflict_files,
        dropped_lines=$dropped_lines, dropped_lines_truncated=$dropped_lines_truncated,
        dropped_lines_omitted=$dropped_lines_omitted, check_tail=$check_tail, detail=$detail,
        refusal_reason=$refusal_reason, created_at=$created_at,
        started_at=$started_at, ended_at=$ended_at WHERE id=$id`).run({ ...row, id });
        return next;
      });
    },
    enqueue(assemblyId: string, task: { id: string; title: string } | null): Landing {
      const now = Date.now();
      const value: Omit<Landing, "id"> = {
        revision: 0,
        assemblyId,
        kind: task ? "part" : "base",
        partId: task?.id ?? null,
        partTitle: task?.title ?? "",
        status: "queued",
        refusalReason: null,
        counted: false,
        tipBefore: null,
        tipAfter: null,
        partHead: null,
        files: [],
        conflictFiles: [],
        droppedLines: [],
        droppedLinesTruncated: false,
        droppedLinesOmitted: 0,
        checkTail: null,
        detail: null,
        createdAt: now,
        startedAt: null,
        endedAt: null,
      };
      return { ...value, id: insertRow(db, "landings", landingToRow(value)) };
    },
    open(assemblyId: string): Landing[] {
      return db
        .query<LandingRow, [string]>(
          "SELECT * FROM landings WHERE assembly_id=?1 AND status IN ('queued','running') ORDER BY id",
        )
        .all(assemblyId)
        .map(landingFromRow);
    },
    landedSince(assemblyId: string, tip: string | null): Landing[] {
      return db
        .query<
          LandingRow,
          [string, string | null]
        >(`SELECT * FROM landings WHERE assembly_id=?1 AND status='landed'
        AND id > COALESCE((SELECT id FROM landings WHERE assembly_id=?1 AND tip_after=?2 AND status='landed' LIMIT 1), 0) ORDER BY id`)
        .all(assemblyId, tip)
        .map(landingFromRow);
    },
    lastFailure(partId: string): Landing | null {
      const row = db
        .query<LandingRow, [string]>(
          "SELECT * FROM landings WHERE part_id=?1 AND status IN ('conflict','checks_failed') ORDER BY id DESC LIMIT 1",
        )
        .get(partId);
      return row ? landingFromRow(row) : null;
    },
  };
}
