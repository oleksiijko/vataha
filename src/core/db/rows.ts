// Row ↔ entity mapping and read helpers for every table. Write queries live with the
// service that owns the table; `insertRow` plus a `…ToRow` mapper covers plain inserts.

import {
  type Agent,
  agentSchema,
  type Connection,
  checksModeSchema,
  connectionSchema,
  type Flow,
  type FlowEvent,
  type FlowRun,
  flowEventSchema,
  flowRunSchema,
  flowSchema,
  ITEM_BASE_KEYS,
  type Item,
  type ItemOfKind,
  type ItemsPage,
  idSchema,
  itemSchema,
  type Landing,
  landingSchema,
  launchSnapshotSchema,
  type PartOverlap,
  type Project,
  partOverlapSchema,
  projectSchema,
  type Room,
  type RoomMember,
  type RoomMessage,
  type RoomMessagesPage,
  type RoomWithMembers,
  roomMemberSchema,
  roomMessageSchema,
  roomSchema,
  type Session,
  type Settings,
  sessionSchema,
  type Task,
  type TaskEvent,
  type Turn,
  type TurnStatus,
  taskEventSchema,
  taskSchema,
  timestampSchema,
  tipCheckSchema,
  turnSchema,
  type Usage,
  usageSchema,
} from "@shared/contracts";
import { z } from "zod";
import type { Db } from "./db";

export type TableName =
  | "projects"
  | "agents"
  | "tasks"
  | "task_events"
  | "sessions"
  | "turns"
  | "items"
  | "rooms"
  | "room_members"
  | "room_messages"
  | "flows"
  | "flow_runs"
  | "flow_events"
  | "connections"
  | "settings"
  | "notes"
  | "assemblies"
  | "assembly_parts"
  | "landings"
  | "assembly_overlaps";

type Value = string | number | bigint | boolean | null;
const COLUMN = /^[a-z_]+$/;

/** Inserts one row; returns its rowid (the new id for integer-keyed tables). */
export function insertRow<R extends { [K in keyof R]: Value }>(
  db: Db,
  table: TableName,
  row: R,
): number {
  const columns = Object.keys(row);
  const bad = columns.find((c) => !COLUMN.test(c));
  if (bad) throw new Error(`Invalid column name "${bad}"`);
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((c) => `$${c}`).join(", ")})`;
  return Number(db.query(sql).run(row as Record<string, Value>).lastInsertRowid);
}

/** Parses a value read from the database, naming the row when it does not match its schema. */
function parse<T>(schema: z.ZodType<T>, value: unknown, table: TableName, key: string | number): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`Row ${key} in ${table} is invalid: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

function json(text: string | null, table: TableName, key: string | number): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Row ${key} in ${table} holds invalid JSON`, { cause: error });
  }
}

const toJson = (value: unknown) => (value === null ? null : JSON.stringify(value));
const bool = (value: number) => value === 1;
const bit = (value: boolean) => (value ? 1 : 0);

// ─── Projects ────────────────────────────────────────────────────────────────────────────

export interface ProjectRow {
  id: string;
  name: string;
  path: string;
  setup_command: string | null;
  check_command: string | null;
  created_at: number;
}

export function projectFromRow(row: ProjectRow): Project {
  return parse(
    projectSchema,
    {
      id: row.id,
      name: row.name,
      path: row.path,
      setupCommand: row.setup_command,
      checkCommand: row.check_command,
      createdAt: row.created_at,
    },
    "projects",
    row.id,
  );
}

export function projectToRow(p: Project): ProjectRow {
  return {
    id: p.id,
    name: p.name,
    path: p.path,
    setup_command: p.setupCommand,
    check_command: p.checkCommand,
    created_at: p.createdAt,
  };
}

export function listProjects(db: Db): Project[] {
  return db
    .query<ProjectRow, []>("SELECT * FROM projects ORDER BY name COLLATE NOCASE")
    .all()
    .map(projectFromRow);
}

export function getProject(db: Db, id: string): Project | null {
  const row = db.query<ProjectRow, [string]>("SELECT * FROM projects WHERE id = ?1").get(id);
  return row ? projectFromRow(row) : null;
}

// ─── Agents ──────────────────────────────────────────────────────────────────────────────

export interface AgentRow {
  id: string;
  revision: number;
  name: string;
  engine_id: string;
  model: string | null;
  engine_mode: string | null;
  autonomy: string;
  instructions: string;
  skills: string;
  color: string;
  created_at: number;
  updated_at: number;
}

export function agentFromRow(row: AgentRow): Agent {
  return parse(
    agentSchema,
    {
      id: row.id,
      revision: row.revision,
      name: row.name,
      engineId: row.engine_id,
      model: row.model,
      engineMode: row.engine_mode,
      autonomy: row.autonomy,
      instructions: row.instructions,
      skills: json(row.skills, "agents", row.id),
      color: row.color,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    "agents",
    row.id,
  );
}

export function agentToRow(a: Agent): AgentRow {
  return {
    id: a.id,
    revision: a.revision,
    name: a.name,
    engine_id: a.engineId,
    model: a.model,
    engine_mode: a.engineMode,
    autonomy: a.autonomy,
    instructions: a.instructions,
    skills: JSON.stringify(a.skills),
    color: a.color,
    created_at: a.createdAt,
    updated_at: a.updatedAt,
  };
}

export function listAgents(db: Db): Agent[] {
  return db
    .query<AgentRow, []>("SELECT * FROM agents ORDER BY name COLLATE NOCASE")
    .all()
    .map(agentFromRow);
}

export function getAgent(db: Db, id: string): Agent | null {
  const row = db.query<AgentRow, [string]>("SELECT * FROM agents WHERE id = ?1").get(id);
  return row ? agentFromRow(row) : null;
}

// ─── Usage ───────────────────────────────────────────────────────────────────────────────

export function sumUsage(usages: readonly Usage[]): Usage | null {
  if (usages.length === 0) return null;
  const optional = (key: "thoughtTokens" | "cachedReadTokens" | "cachedWriteTokens") => {
    const reported = usages.filter((u) => u[key] !== undefined);
    return reported.length === 0 ? undefined : reported.reduce((sum, u) => sum + (u[key] ?? 0), 0);
  };
  const total: Usage = {
    inputTokens: usages.reduce((sum, u) => sum + u.inputTokens, 0),
    outputTokens: usages.reduce((sum, u) => sum + u.outputTokens, 0),
    totalTokens: usages.reduce((sum, u) => sum + u.totalTokens, 0),
  };
  const thought = optional("thoughtTokens");
  const cachedRead = optional("cachedReadTokens");
  const cachedWrite = optional("cachedWriteTokens");
  if (thought !== undefined) total.thoughtTokens = thought;
  if (cachedRead !== undefined) total.cachedReadTokens = cachedRead;
  if (cachedWrite !== undefined) total.cachedWriteTokens = cachedWrite;
  return total;
}

/** Summed turn usage per task id, for the tasks given (or all tasks). */
function taskUsage(db: Db, taskId?: string): Map<string, Usage | null> {
  const sql = `SELECT s.task_id AS task_id, t.id AS turn_id, t.usage AS usage
    FROM turns t JOIN sessions s ON s.id = t.session_id
    WHERE t.usage IS NOT NULL AND s.task_id IS NOT NULL ${taskId ? "AND s.task_id = ?1" : ""}`;
  const rows = db
    .query<{ task_id: string; turn_id: string; usage: string }, [string] | []>(sql)
    .all(...(taskId ? [taskId] : []));
  const byTask = new Map<string, Usage[]>();
  for (const row of rows) {
    const usage = parse(usageSchema, json(row.usage, "turns", row.turn_id), "turns", row.turn_id);
    byTask.set(row.task_id, [...(byTask.get(row.task_id) ?? []), usage]);
  }
  return new Map([...byTask].map(([id, list]) => [id, sumUsage(list)]));
}

// ─── Tasks ───────────────────────────────────────────────────────────────────────────────

const TASK_LAUNCH = `(SELECT json_set(s.launch_snapshot, '$.agentRevision', s.agent_revision) FROM sessions s
  WHERE s.task_id = tasks.id AND EXISTS (SELECT 1 FROM turns t WHERE t.session_id = s.id)
  ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1) AS launch_snapshot`;

export interface TaskRow {
  auto_resume?: string | null;
  issue_url?: string | null;
  task_type?: string;
  id: string;
  revision: number;
  kind: string;
  parent_task_id: string | null;
  project_id: string;
  agent_id: string | null;
  title: string;
  prompt: string;
  status: string;
  attention: string | null;
  activity: string | null;
  activity_at: number;
  checks: string | null;
  position: number;
  isolation: string;
  base_ref: string | null;
  base_sha: string | null;
  linked_task_ids?: string | null;
  existing_branch?: string | null;
  issue_number?: number | null;
  branch: string | null;
  worktree_path: string | null;
  room_id: string | null;
  flow_block_id: string | null;
  git: string | null;
  pull_request: string | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  refresh_launch?: number;
  /** Selected from the latest prompted session; never written into the task row. */
  launch_snapshot?: string | null;
  last_output_seq: number;
  last_seen_seq: number;
  read_revision: number;
}

/** `usage` is not a column: it is summed from the task's turns. */
export function taskFromRow(row: TaskRow, usage: Usage | null): Task {
  return parse(
    taskSchema,
    {
      id: row.id,
      revision: row.revision,
      kind: row.kind,
      parentTaskId: row.parent_task_id,
      projectId: row.project_id,
      agentId: row.agent_id,
      title: row.title,
      autoResume: json(row.auto_resume ?? null, "tasks", row.id),
      prompt: row.prompt,
      issueUrl: row.issue_url ?? null,
      taskType: row.task_type ?? "task",
      status: row.status,
      attention: json(row.attention, "tasks", row.id),
      activity: row.activity,
      activityAt: row.activity_at,
      checks: json(row.checks, "tasks", row.id),
      position: row.position,
      isolation: row.isolation,
      baseRef: row.base_ref,
      baseSha: row.base_sha,
      ...(row.linked_task_ids ? { linkedTaskIds: json(row.linked_task_ids, "tasks", row.id) } : {}),
      existingBranch: row.existing_branch ?? null,
      issueNumber: row.issue_number ?? null,
      branch: row.branch,
      worktreePath: row.worktree_path,
      roomId: row.room_id,
      flowBlockId: row.flow_block_id,
      git: json(row.git, "tasks", row.id),
      pullRequest: json(row.pull_request, "tasks", row.id),
      usage,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
      launch: json(row.launch_snapshot ?? null, "sessions", row.id),
      refreshLaunch: row.refresh_launch === 1,
      readState: {
        outputSeq: row.last_output_seq,
        seenSeq: row.last_seen_seq,
        revision: row.read_revision,
      },
    },
    "tasks",
    row.id,
  );
}

export function taskToRow(
  t: Task,
): Omit<TaskRow, "last_output_seq" | "last_seen_seq" | "read_revision" | "revision"> {
  return {
    id: t.id,
    kind: t.kind,
    parent_task_id: t.parentTaskId,
    project_id: t.projectId,
    agent_id: t.agentId,
    title: t.title,
    auto_resume: toJson(t.autoResume ?? null),
    prompt: t.prompt,
    issue_url: t.issueUrl ?? null,
    task_type: t.taskType ?? "task",
    status: t.status,
    attention: toJson(t.attention),
    activity: t.activity,
    activity_at: t.activityAt,
    checks: toJson(t.checks),
    position: t.position,
    isolation: t.isolation,
    base_ref: t.baseRef,
    base_sha: t.baseSha,
    linked_task_ids: toJson(t.linkedTaskIds ?? null),
    existing_branch: t.existingBranch ?? null,
    issue_number: t.issueNumber ?? null,
    branch: t.branch,
    worktree_path: t.worktreePath,
    room_id: t.roomId,
    flow_block_id: t.flowBlockId,
    git: toJson(t.git),
    pull_request: toJson(t.pullRequest),
    created_at: t.createdAt,
    updated_at: t.updatedAt,
    archived_at: t.archivedAt,
    refresh_launch: t.refreshLaunch ? 1 : 0,
  };
}

/** Tasks in board order. Archived tasks are left out unless asked for. */
export function listTasks(db: Db, options: { includeArchived?: boolean } = {}): Task[] {
  const where = options.includeArchived ? "" : "WHERE archived_at IS NULL";
  const rows = db
    .query<TaskRow, []>(
      `SELECT tasks.*, ${TASK_LAUNCH} FROM tasks ${where} ORDER BY position, created_at`,
    )
    .all();
  const usage = taskUsage(db);
  return rows.map((row) => taskFromRow(row, usage.get(row.id) ?? null));
}

export function getTask(db: Db, id: string): Task | null {
  const row = db
    .query<TaskRow, [string]>(`SELECT tasks.*, ${TASK_LAUNCH} FROM tasks WHERE id = ?1`)
    .get(id);
  return row ? taskFromRow(row, taskUsage(db, id).get(id) ?? null) : null;
}

// ─── Sessions ────────────────────────────────────────────────────────────────────────────

export interface SessionRow {
  id: string;
  kind: string;
  task_id: string | null;
  engine_id: string;
  engine_session_id: string | null;
  cwd: string;
  mcp_key: string;
  created_at: number;
  launch_snapshot?: string | null;
  agent_revision?: number | null;
}

export function sessionFromRow(row: SessionRow): Session {
  return parse(
    sessionSchema,
    {
      id: row.id,
      kind: row.kind,
      taskId: row.task_id,
      engineId: row.engine_id,
      engineSessionId: row.engine_session_id,
      cwd: row.cwd,
      createdAt: row.created_at,
      launch:
        row.launch_snapshot == null
          ? null
          : {
              ...launchSnapshotSchema.parse(json(row.launch_snapshot, "sessions", row.id)),
              agentRevision: row.agent_revision ?? null,
            },
    },
    "sessions",
    row.id,
  );
}

/** The MCP key is a secret kept out of the Session entity, so it is passed separately. */
export function sessionToRow(s: Session, mcpKey: string): SessionRow {
  const { agentRevision = null, ...snapshot } = s.launch ?? {};
  return {
    id: s.id,
    kind: s.kind,
    task_id: s.taskId,
    engine_id: s.engineId,
    engine_session_id: s.engineSessionId,
    cwd: s.cwd,
    mcp_key: mcpKey,
    created_at: s.createdAt,
    agent_revision: agentRevision,
    launch_snapshot: toJson(s.launch ? snapshot : null),
  };
}

export function getSession(db: Db, id: string): Session | null {
  const row = db.query<SessionRow, [string]>("SELECT * FROM sessions WHERE id = ?1").get(id);
  return row ? sessionFromRow(row) : null;
}

/** The newest session of a task. */
export function getTaskSession(db: Db, taskId: string): Session | null {
  const row = db
    .query<SessionRow, [string]>(
      "SELECT * FROM sessions WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get(taskId);
  return row ? sessionFromRow(row) : null;
}

/** Every session of a task, oldest first. */
export function listTaskSessionIds(db: Db, taskId: string): string[] {
  return db
    .query<{ id: string }, [string]>(
      "SELECT id FROM sessions WHERE task_id = ?1 ORDER BY created_at, rowid",
    )
    .all(taskId)
    .map((row) => row.id);
}

/** Setup consent and ordinary project writes share the configuration's revision. */
export function getProjectRevision(db: Db, projectId: string): number {
  return (
    db
      .query<{ revision: number }, [string]>(
        "SELECT revision FROM project_config WHERE project_id = ?1",
      )
      .get(projectId)?.revision ?? 0
  );
}

/** The newest setup-chat session. */
export function getSetupSession(db: Db): Session | null {
  const row = db
    .query<SessionRow, []>(
      "SELECT * FROM sessions WHERE kind = 'setup' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get();
  return row ? sessionFromRow(row) : null;
}

/** Resolves the session an MCP request belongs to. */
export function getSessionByMcpKey(db: Db, mcpKey: string): Session | null {
  const row = db
    .query<SessionRow, [string]>("SELECT * FROM sessions WHERE mcp_key = ?1")
    .get(mcpKey);
  return row ? sessionFromRow(row) : null;
}

export function getSessionMcpKey(db: Db, sessionId: string): string | null {
  return (
    db
      .query<{ mcp_key: string }, [string]>("SELECT mcp_key FROM sessions WHERE id = ?1")
      .get(sessionId)?.mcp_key ?? null
  );
}

// ─── Turns ───────────────────────────────────────────────────────────────────────────────

export interface TurnRow {
  id: string;
  session_id: string;
  origin: string;
  status: string;
  stop_reason: string | null;
  wake_depth: number;
  usage: string | null;
  started_at: number;
  ended_at: number | null;
}

export function turnFromRow(row: TurnRow): Turn {
  return parse(
    turnSchema,
    {
      id: row.id,
      sessionId: row.session_id,
      origin: row.origin,
      status: row.status,
      stopReason: row.stop_reason,
      wakeDepth: row.wake_depth,
      usage: json(row.usage, "turns", row.id),
      startedAt: row.started_at,
      endedAt: row.ended_at,
    },
    "turns",
    row.id,
  );
}

export function turnToRow(t: Turn): TurnRow {
  return {
    id: t.id,
    session_id: t.sessionId,
    origin: t.origin,
    status: t.status,
    stop_reason: t.stopReason,
    wake_depth: t.wakeDepth,
    usage: toJson(t.usage),
    started_at: t.startedAt,
    ended_at: t.endedAt,
  };
}

export function getTurn(db: Db, id: string): Turn | null {
  const row = db.query<TurnRow, [string]>("SELECT * FROM turns WHERE id = ?1").get(id);
  return row ? turnFromRow(row) : null;
}

export function listTurns(db: Db, sessionId: string): Turn[] {
  return db
    .query<TurnRow, [string]>(
      "SELECT * FROM turns WHERE session_id = ?1 ORDER BY started_at, rowid",
    )
    .all(sessionId)
    .map(turnFromRow);
}

/** Every turn in a status, across sessions (for example `running` turns at boot). */
export function listTurnsByStatus(db: Db, status: TurnStatus): Turn[] {
  return db
    .query<TurnRow, [string]>("SELECT * FROM turns WHERE status = ?1 ORDER BY started_at")
    .all(status)
    .map(turnFromRow);
}

// ─── Items ───────────────────────────────────────────────────────────────────────────────

export interface ItemRow {
  id: string;
  session_id: string;
  turn_id: string | null;
  seq: number;
  kind: string;
  data: string;
  created_at: number;
  updated_at: number;
}

export function itemFromRow(row: ItemRow): Item {
  const data = json(row.data, "items", row.id);
  return parse(
    itemSchema,
    {
      ...(typeof data === "object" ? data : {}),
      id: row.id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      seq: row.seq,
      kind: row.kind,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    "items",
    row.id,
  );
}

/** The kind-specific fields go to the `data` column. */
export function itemToRow(item: Item): ItemRow {
  const data: Record<string, unknown> = { ...item };
  for (const key of [...ITEM_BASE_KEYS, "kind"]) delete data[key];
  return {
    id: item.id,
    session_id: item.sessionId,
    turn_id: item.turnId,
    seq: item.seq,
    kind: item.kind,
    data: JSON.stringify(data),
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  };
}

export function getItem(db: Db, id: string): Item | null {
  const row = db.query<ItemRow, [string]>("SELECT * FROM items WHERE id = ?1").get(id);
  return row ? itemFromRow(row) : null;
}

/** Every request of a kind still waiting for the user, oldest first. */
export function listPendingRequests<K extends "question" | "permission">(
  db: Db,
  kind: K,
): ItemOfKind<K>[] {
  return db
    .query<ItemRow, [string]>(
      "SELECT * FROM items WHERE kind = ?1 AND json_extract(data, '$.status') = 'pending' ORDER BY created_at, seq",
    )
    .all(kind)
    .map(itemFromRow)
    .filter((item): item is ItemOfKind<K> => item.kind === kind);
}

/** A page of items in ascending seq order, ending just before `before` (or at the newest). */
export function listItems(
  db: Db,
  sessionId: string,
  page: { before?: number | undefined; limit: number },
): ItemsPage {
  const rows = db
    .query<ItemRow, [string, number | null, number]>(
      "SELECT * FROM items WHERE session_id = ?1 AND (?2 IS NULL OR seq < ?2) ORDER BY seq DESC LIMIT ?3",
    )
    .all(sessionId, page.before ?? null, page.limit + 1);
  return {
    items: rows.slice(0, page.limit).reverse().map(itemFromRow),
    hasMore: rows.length > page.limit,
  };
}

// ─── Rooms ───────────────────────────────────────────────────────────────────────────────

export interface RoomRow {
  revision: number;
  id: string;
  name: string;
  paused: number;
  pause_reason: string | null;
  pause_kind: string | null;
  created_at: number;
}

export function roomFromRow(row: RoomRow): Room {
  return parse(
    roomSchema,
    {
      revision: row.revision,
      id: row.id,
      name: row.name,
      paused: bool(row.paused),
      pauseReason: row.pause_reason,
      pauseKind: row.pause_kind,
      createdAt: row.created_at,
    },
    "rooms",
    row.id,
  );
}

export function roomToRow(r: Room): RoomRow {
  return {
    revision: r.revision,
    id: r.id,
    name: r.name,
    paused: bit(r.paused),
    pause_reason: r.pauseReason,
    pause_kind: r.pauseKind,
    created_at: r.createdAt,
  };
}

export interface RoomMemberRow {
  room_id: string;
  task_id: string;
  handle: string;
  joined_at: number;
  last_read_message_id: number;
}

export function roomMemberFromRow(row: RoomMemberRow): RoomMember {
  return parse(
    roomMemberSchema,
    {
      roomId: row.room_id,
      taskId: row.task_id,
      handle: row.handle,
      joinedAt: row.joined_at,
      lastReadMessageId: row.last_read_message_id,
    },
    "room_members",
    `${row.room_id}/${row.task_id}`,
  );
}

export function roomMemberToRow(m: RoomMember): RoomMemberRow {
  return {
    room_id: m.roomId,
    task_id: m.taskId,
    handle: m.handle,
    joined_at: m.joinedAt,
    last_read_message_id: m.lastReadMessageId,
  };
}

export function listRooms(db: Db): Room[] {
  return db.query<RoomRow, []>("SELECT * FROM rooms ORDER BY created_at").all().map(roomFromRow);
}

export function getRoom(db: Db, id: string): Room | null {
  const row = db.query<RoomRow, [string]>("SELECT * FROM rooms WHERE id = ?1").get(id);
  return row ? roomFromRow(row) : null;
}

export function listRoomMembers(db: Db, roomId: string): RoomMember[] {
  return db
    .query<RoomMemberRow, [string]>(
      "SELECT * FROM room_members WHERE room_id = ?1 ORDER BY joined_at",
    )
    .all(roomId)
    .map(roomMemberFromRow);
}

export function listRoomsWithMembers(db: Db): RoomWithMembers[] {
  const members = db
    .query<RoomMemberRow, []>("SELECT * FROM room_members ORDER BY joined_at")
    .all()
    .map(roomMemberFromRow);
  return listRooms(db).map((room) => ({
    ...room,
    members: members.filter((m) => m.roomId === room.id),
  }));
}

export function getRoomWithMembers(db: Db, id: string): RoomWithMembers | null {
  const room = getRoom(db, id);
  return room ? { ...room, members: listRoomMembers(db, id) } : null;
}

export interface RoomMessageRow {
  id: number;
  room_id: string;
  sender: string;
  sender_task_id: string | null;
  text: string;
  mentions: string;
  depth: number;
  created_at: number;
}

export function roomMessageFromRow(row: RoomMessageRow): RoomMessage {
  return parse(
    roomMessageSchema,
    {
      id: row.id,
      roomId: row.room_id,
      sender: row.sender,
      senderTaskId: row.sender_task_id,
      text: row.text,
      mentions: json(row.mentions, "room_messages", row.id),
      depth: row.depth,
      createdAt: row.created_at,
    },
    "room_messages",
    row.id,
  );
}

/** Without `id`: the database assigns it (see `insertRow`'s return value). */
export function roomMessageToRow(m: Omit<RoomMessage, "id">): Omit<RoomMessageRow, "id"> {
  return {
    room_id: m.roomId,
    sender: m.sender,
    sender_task_id: m.senderTaskId,
    text: m.text,
    mentions: JSON.stringify(m.mentions),
    depth: m.depth,
    created_at: m.createdAt,
  };
}

export function getRoomMessage(db: Db, id: number): RoomMessage | null {
  const row = db
    .query<RoomMessageRow, [number]>("SELECT * FROM room_messages WHERE id = ?1")
    .get(id);
  return row ? roomMessageFromRow(row) : null;
}

/** A page of messages in ascending id order, ending just before `before` (or at the newest). */
export function listRoomMessages(
  db: Db,
  roomId: string,
  page: { before?: number | undefined; limit: number },
): RoomMessagesPage {
  const rows = db
    .query<RoomMessageRow, [string, number | null, number]>(
      "SELECT * FROM room_messages WHERE room_id = ?1 AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3",
    )
    .all(roomId, page.before ?? null, page.limit + 1);
  return {
    messages: rows.slice(0, page.limit).reverse().map(roomMessageFromRow),
    hasMore: rows.length > page.limit,
  };
}

// ─── Flows ───────────────────────────────────────────────────────────────────────────────

export interface FlowRow {
  revision: number;
  id: string;
  name: string;
  graph: string;
  created_at: number;
  updated_at: number;
}

export function flowFromRow(row: FlowRow): Flow {
  return parse(
    flowSchema,
    {
      revision: row.revision,
      id: row.id,
      name: row.name,
      graph: json(row.graph, "flows", row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    "flows",
    row.id,
  );
}

export function flowToRow(f: Flow): FlowRow {
  return {
    revision: f.revision,
    id: f.id,
    name: f.name,
    graph: JSON.stringify(f.graph),
    created_at: f.createdAt,
    updated_at: f.updatedAt,
  };
}

export function listFlows(db: Db): Flow[] {
  return db
    .query<FlowRow, []>("SELECT * FROM flows ORDER BY name COLLATE NOCASE")
    .all()
    .map(flowFromRow);
}

export function getFlow(db: Db, id: string): Flow | null {
  const row = db.query<FlowRow, [string]>("SELECT * FROM flows WHERE id = ?1").get(id);
  return row ? flowFromRow(row) : null;
}

export interface FlowRunRow {
  revision: number;
  id: string;
  flow_id: string | null;
  task_id: string;
  snapshot: string;
  state: string;
  status: string;
  created_at: number;
  updated_at: number;
}

export function flowRunFromRow(row: FlowRunRow): FlowRun {
  return parse(
    flowRunSchema,
    {
      revision: row.revision,
      id: row.id,
      flowId: row.flow_id,
      taskId: row.task_id,
      snapshot: json(row.snapshot, "flow_runs", row.id),
      state: json(row.state, "flow_runs", row.id),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    "flow_runs",
    row.id,
  );
}

export function flowRunToRow(r: FlowRun): FlowRunRow {
  return {
    revision: r.revision,
    id: r.id,
    flow_id: r.flowId,
    task_id: r.taskId,
    snapshot: JSON.stringify(r.snapshot),
    state: JSON.stringify(r.state),
    status: r.status,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
  };
}

export function getFlowRun(db: Db, id: string): FlowRun | null {
  const row = db.query<FlowRunRow, [string]>("SELECT * FROM flow_runs WHERE id = ?1").get(id);
  return row ? flowRunFromRow(row) : null;
}

/** The run a flow card belongs to. */
export function getFlowRunByTask(db: Db, taskId: string): FlowRun | null {
  const row = db
    .query<FlowRunRow, [string]>("SELECT * FROM flow_runs WHERE task_id = ?1")
    .get(taskId);
  return row ? flowRunFromRow(row) : null;
}

export interface FlowEventRow {
  id: number;
  flow_run_id: string;
  kind: string;
  data: string;
  created_at: number;
}

export function flowEventFromRow(row: FlowEventRow): FlowEvent {
  return parse(
    flowEventSchema,
    {
      id: row.id,
      flowRunId: row.flow_run_id,
      kind: row.kind,
      data: json(row.data, "flow_events", row.id),
      createdAt: row.created_at,
    },
    "flow_events",
    row.id,
  );
}

/** Without `id`: the database assigns it. */
export function flowEventToRow(e: Omit<FlowEvent, "id">): Omit<FlowEventRow, "id"> {
  return {
    flow_run_id: e.flowRunId,
    kind: e.kind,
    data: JSON.stringify(e.data),
    created_at: e.createdAt,
  };
}

export function listFlowEvents(db: Db, flowRunId: string): FlowEvent[] {
  return db
    .query<FlowEventRow, [string]>("SELECT * FROM flow_events WHERE flow_run_id = ?1 ORDER BY id")
    .all(flowRunId)
    .map(flowEventFromRow);
}

// ─── Task events ─────────────────────────────────────────────────────────────────────────

export interface TaskEventRow {
  id: number;
  task_id: string;
  kind: string;
  data: string;
  created_at: number;
}

export function taskEventFromRow(row: TaskEventRow): TaskEvent {
  return parse(
    taskEventSchema,
    {
      id: row.id,
      taskId: row.task_id,
      kind: row.kind,
      data: json(row.data, "task_events", row.id),
      createdAt: row.created_at,
    },
    "task_events",
    row.id,
  );
}

/** Without `id`: the database assigns it. */
export function taskEventToRow(e: Omit<TaskEvent, "id">): Omit<TaskEventRow, "id"> {
  return {
    task_id: e.taskId,
    kind: e.kind,
    data: JSON.stringify(e.data),
    created_at: e.createdAt,
  };
}

/** Task history in the order it happened; `since` is inclusive, in epoch milliseconds. */
export function listTaskEvents(
  db: Db,
  filter: { taskId?: string; projectId?: string; since?: number } = {},
): TaskEvent[] {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (filter.taskId !== undefined) {
    where.push("e.task_id = $taskId");
    params.taskId = filter.taskId;
  }
  if (filter.projectId !== undefined) {
    where.push("t.project_id = $projectId");
    params.projectId = filter.projectId;
  }
  if (filter.since !== undefined) {
    where.push("e.created_at >= $since");
    params.since = filter.since;
  }
  const sql = `SELECT e.* FROM task_events e JOIN tasks t ON t.id = e.task_id${
    where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""
  } ORDER BY e.id`;
  return db
    .query<TaskEventRow, [Record<string, string | number>]>(sql)
    .all(params)
    .map(taskEventFromRow);
}

// ─── Connections ─────────────────────────────────────────────────────────────────────────

export interface ConnectionRow {
  id: string;
  name: string;
  transport: string;
  config: string;
  enabled: number;
  created_at: number;
}

export function connectionFromRow(row: ConnectionRow): Connection {
  return parse(
    connectionSchema,
    {
      id: row.id,
      name: row.name,
      transport: row.transport,
      config: json(row.config, "connections", row.id),
      enabled: bool(row.enabled),
      createdAt: row.created_at,
    },
    "connections",
    row.id,
  );
}

export function connectionToRow(c: Connection): ConnectionRow {
  return {
    id: c.id,
    name: c.name,
    transport: c.transport,
    config: JSON.stringify(c.config),
    enabled: bit(c.enabled),
    created_at: c.createdAt,
  };
}

export function listConnections(db: Db): Connection[] {
  return db
    .query<ConnectionRow, []>("SELECT * FROM connections ORDER BY name COLLATE NOCASE")
    .all()
    .map(connectionFromRow);
}

export function getConnection(db: Db, id: string): Connection | null {
  const row = db.query<ConnectionRow, [string]>("SELECT * FROM connections WHERE id = ?1").get(id);
  return row ? connectionFromRow(row) : null;
}

// ─── Settings ────────────────────────────────────────────────────────────────────────────

const jsonSchema = z.json();

export function listSettings(db: Db): Settings {
  const rows = db
    .query<{ key: string; value: string }, []>("SELECT key, value FROM settings ORDER BY key")
    .all();
  return Object.fromEntries(
    rows.map((r) => [
      r.key,
      parse(jsonSchema, json(r.value, "settings", r.key), "settings", r.key),
    ]),
  );
}

/** The stored value, or undefined when the key is not set. */
export function getSetting(db: Db, key: string): z.infer<typeof jsonSchema> | undefined {
  const row = db
    .query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?1")
    .get(key);
  return row ? parse(jsonSchema, json(row.value, "settings", key), "settings", key) : undefined;
}

// ─── Assemblies (section 22) ─────────────────────────────────────────────────────────────

const countSchema = z.number().int().nonnegative();

/** An assembly's own row. Its card's task and its parts complete the view (`assembly/view.ts`). */
export const assemblyRecordSchema = z.object({
  revision: countSchema,
  taskId: idSchema,
  verifiedTip: z.string(),
  contract: z.string(),
  contractUpdatedAt: timestampSchema,
  paused: z.boolean(),
  checksMode: checksModeSchema,
  tipCheck: tipCheckSchema,
  /** Titles of deleted parts by id, for their dependents. */
  removedParts: z.record(idSchema, z.string()),
  updatedAt: timestampSchema,
});
export type AssemblyRecord = z.infer<typeof assemblyRecordSchema>;

export interface AssemblyRow {
  revision: number;
  task_id: string;
  verified_tip: string;
  contract: string;
  contract_updated_at: number;
  paused: number;
  checks_mode: string;
  tip_check: string;
  removed_parts: string;
  updated_at: number;
}

export function assemblyRecordFromRow(row: AssemblyRow): AssemblyRecord {
  return parse(
    assemblyRecordSchema,
    {
      taskId: row.task_id,
      revision: row.revision,
      verifiedTip: row.verified_tip,
      contract: row.contract,
      contractUpdatedAt: row.contract_updated_at,
      paused: bool(row.paused),
      checksMode: row.checks_mode,
      tipCheck: json(row.tip_check, "assemblies", row.task_id),
      removedParts: json(row.removed_parts, "assemblies", row.task_id),
      updatedAt: row.updated_at,
    },
    "assemblies",
    row.task_id,
  );
}

export function assemblyRecordToRow(a: AssemblyRecord): AssemblyRow {
  return {
    task_id: a.taskId,
    revision: a.revision,
    verified_tip: a.verifiedTip,
    contract: a.contract,
    contract_updated_at: a.contractUpdatedAt,
    paused: bit(a.paused),
    checks_mode: a.checksMode,
    tip_check: JSON.stringify(a.tipCheck),
    removed_parts: JSON.stringify(a.removedParts),
    updated_at: a.updatedAt,
  };
}

/** Assemblies whose card is not archived, in board order. */
export function listAssemblyRecords(db: Db): AssemblyRecord[] {
  return db
    .query<AssemblyRow, []>(
      `SELECT a.* FROM assemblies a JOIN tasks t ON t.id = a.task_id
       WHERE t.archived_at IS NULL ORDER BY t.position, t.created_at`,
    )
    .all()
    .map(assemblyRecordFromRow);
}

export function getAssemblyRecord(db: Db, taskId: string): AssemblyRecord | null {
  const row = db
    .query<AssemblyRow, [string]>("SELECT * FROM assemblies WHERE task_id = ?1")
    .get(taskId);
  return row ? assemblyRecordFromRow(row) : null;
}

/** A part's integration state; its task is the part. */
export const partRecordSchema = z.object({
  taskId: idSchema,
  dependsOn: z.array(idSchema),
  landedSha: z.string().nullable(),
  lastSyncedTip: z.string().nullable(),
  checkOutputs: z.array(z.string()),
  excluded: z.boolean(),
  attempts: countSchema,
  pendingCommits: countSchema,
  commitAsked: z.boolean(),
  /** The tip a merge Vataha started in the part's worktree is merging. */
  merging: z.string().nullable(),
  approvedMerges: z.array(z.string()),
  nextPromptLines: z.array(z.string()),
  contractSeenAt: timestampSchema.nullable(),
});
export type PartRecord = z.infer<typeof partRecordSchema>;

export interface PartRow {
  task_id: string;
  depends_on: string;
  landed_sha: string | null;
  last_synced_tip: string | null;
  check_outputs: string;
  excluded: number;
  attempts: number;
  pending_commits: number;
  commit_asked: number;
  merging: string | null;
  approved_merges: string;
  next_prompt_lines: string;
  contract_seen_at: number | null;
}

export function partRecordFromRow(row: PartRow): PartRecord {
  return parse(
    partRecordSchema,
    {
      taskId: row.task_id,
      dependsOn: json(row.depends_on, "assembly_parts", row.task_id),
      landedSha: row.landed_sha,
      lastSyncedTip: row.last_synced_tip,
      checkOutputs: json(row.check_outputs, "assembly_parts", row.task_id),
      excluded: bool(row.excluded),
      attempts: row.attempts,
      pendingCommits: row.pending_commits,
      commitAsked: bool(row.commit_asked),
      merging: row.merging,
      approvedMerges: json(row.approved_merges, "assembly_parts", row.task_id),
      nextPromptLines: json(row.next_prompt_lines, "assembly_parts", row.task_id),
      contractSeenAt: row.contract_seen_at,
    },
    "assembly_parts",
    row.task_id,
  );
}

export function partRecordToRow(p: PartRecord): PartRow {
  return {
    task_id: p.taskId,
    depends_on: JSON.stringify(p.dependsOn),
    landed_sha: p.landedSha,
    last_synced_tip: p.lastSyncedTip,
    check_outputs: JSON.stringify(p.checkOutputs),
    excluded: bit(p.excluded),
    attempts: p.attempts,
    pending_commits: p.pendingCommits,
    commit_asked: bit(p.commitAsked),
    merging: p.merging,
    approved_merges: JSON.stringify(p.approvedMerges),
    next_prompt_lines: JSON.stringify(p.nextPromptLines),
    contract_seen_at: p.contractSeenAt,
  };
}

/** The parts of an assembly in creation order, archived ones included. */
export function listPartRecords(db: Db, assemblyId: string): PartRecord[] {
  return db
    .query<PartRow, [string]>(
      `SELECT p.* FROM assembly_parts p JOIN tasks t ON t.id = p.task_id
       WHERE t.parent_task_id = ?1 ORDER BY t.created_at, t.rowid`,
    )
    .all(assemblyId)
    .map(partRecordFromRow);
}

export interface LandingRow {
  revision: number;
  dropped_lines_truncated: number;
  dropped_lines_omitted: number;
  id: number;
  assembly_id: string;
  kind: string;
  part_id: string | null;
  part_title: string;
  status: string;
  refusal_reason: string | null;
  counted: number;
  tip_before: string | null;
  tip_after: string | null;
  part_head: string | null;
  files: string;
  conflict_files: string;
  dropped_lines: string;
  check_tail: string | null;
  detail: string | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
}

export function landingFromRow(row: LandingRow): Landing {
  return parse(
    landingSchema,
    {
      id: row.id,
      revision: row.revision,
      droppedLinesTruncated: bool(row.dropped_lines_truncated),
      droppedLinesOmitted: row.dropped_lines_omitted,
      assemblyId: row.assembly_id,
      kind: row.kind,
      partId: row.part_id,
      partTitle: row.part_title,
      status: row.status,
      refusalReason: row.refusal_reason,
      counted: bool(row.counted),
      tipBefore: row.tip_before,
      tipAfter: row.tip_after,
      partHead: row.part_head,
      files: json(row.files, "landings", row.id),
      conflictFiles: json(row.conflict_files, "landings", row.id),
      droppedLines: json(row.dropped_lines, "landings", row.id),
      checkTail: row.check_tail,
      detail: row.detail,
      createdAt: row.created_at,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    },
    "landings",
    row.id,
  );
}

/** Without `id`: the database assigns it. */
export function landingToRow(l: Omit<Landing, "id">): Omit<LandingRow, "id"> {
  return {
    assembly_id: l.assemblyId,
    revision: l.revision,
    dropped_lines_truncated: bit(l.droppedLinesTruncated),
    dropped_lines_omitted: l.droppedLinesOmitted,
    kind: l.kind,
    part_id: l.partId,
    part_title: l.partTitle,
    status: l.status,
    refusal_reason: l.refusalReason,
    counted: bit(l.counted),
    tip_before: l.tipBefore,
    tip_after: l.tipAfter,
    part_head: l.partHead,
    files: JSON.stringify(l.files),
    conflict_files: JSON.stringify(l.conflictFiles),
    dropped_lines: JSON.stringify(l.droppedLines),
    check_tail: l.checkTail,
    detail: l.detail,
    created_at: l.createdAt,
    started_at: l.startedAt,
    ended_at: l.endedAt,
  };
}

/** One page of an assembly's landing log, newest first; `before` is a landing id. */
export function pageLandings(
  db: Db,
  assemblyId: string,
  page: { before?: number; limit: number },
): { landings: Landing[]; hasMore: boolean } {
  const rows = db
    .query<LandingRow, [string, number, number]>(
      "SELECT * FROM landings WHERE assembly_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3",
    )
    .all(assemblyId, page.before ?? Number.MAX_SAFE_INTEGER, page.limit + 1);
  return {
    landings: rows.slice(0, page.limit).map(landingFromRow),
    hasMore: rows.length > page.limit,
  };
}

/** The newest landing of each part of an assembly, by part id. */
export function lastLandingByPart(db: Db, assemblyId: string): Map<string, Landing> {
  const rows = db
    .query<LandingRow, [string]>(
      `SELECT l.* FROM landings l
       WHERE l.assembly_id = ?1 AND l.part_id IS NOT NULL
         AND l.id = (SELECT MAX(id) FROM landings WHERE part_id = l.part_id)`,
    )
    .all(assemblyId);
  const byPart = new Map<string, Landing>();
  for (const row of rows) if (row.part_id !== null) byPart.set(row.part_id, landingFromRow(row));
  return byPart;
}

export interface OverlapRow {
  assembly_id: string;
  part_a: string;
  part_b: string;
  path: string;
  created_at: number;
}

export function listOverlaps(db: Db, assemblyId: string): PartOverlap[] {
  return db
    .query<OverlapRow, [string]>(
      "SELECT * FROM assembly_overlaps WHERE assembly_id = ?1 ORDER BY created_at, path",
    )
    .all(assemblyId)
    .map((row) =>
      parse(
        partOverlapSchema,
        { partA: row.part_a, partB: row.part_b, path: row.path, at: row.created_at },
        "assembly_overlaps",
        `${row.part_a}+${row.part_b}:${row.path}`,
      ),
    );
}
