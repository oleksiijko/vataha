// Numeric limits named in docs/ARCHITECTURE.md, plus input caps for the API.

const MINUTE = 60_000;

// Rooms (section 9)
export const ROOM_MAX_DEPTH = 6;
export const ROOM_MAX_WAKES_PER_HOUR = 12;
export const ROOM_DIGEST_MAX_MESSAGES = 20;
export const ROOM_DIGEST_MAX_BYTES = 8 * 1024;

// Flows (section 10)
export const FLOW_DEFAULT_MAX_STEPS = 20;
export const FLOW_MAX_STEPS_LIMIT = 200;
export const FLOW_MAX_BLOCKS = 50;
export const FLOW_OUTPUT_MAX_FIELDS = 32;
export const FLOW_SWITCH_MAX_CASES = 16;
export const FLOW_SUBFLOW_MAX_DEPTH = 3;
export const FLOW_MAX_EDGES = 200;
export const TEAM_MIN_MEMBERS = 2;
export const TEAM_MAX_MEMBERS = 5;
export const FLOW_REMINDER_TURNS = 1;
export const RACE_MIN_CONTENDERS = 2;
export const RACE_MAX_CONTENDERS = 3;
export const DEBATE_MIN_ROUNDS = 1;
export const DEBATE_MAX_ROUNDS = 3;
export const DEBATE_DEFAULT_ROUNDS = 2;
export const LOOP_MAX_ROUNDS_LIMIT = 20;
export const FLOW_COMMAND_MIN_TIMEOUT_MS = 1_000;
export const FLOW_COMMAND_DEFAULT_TIMEOUT_MS = 10 * MINUTE;
export const FLOW_COMMAND_MAX_TIMEOUT_MS = 60 * MINUTE;
/** `finish.data`: a flat JSON object of at most this many bytes. */
export const FINISH_DATA_MAX_BYTES = 16 * 1024;
/** The `<finish>` text fallback: how much of the end of the turn's messages is read, and the block's cap. */
export const FINISH_SCAN_MAX_BYTES = 64 * 1024;
export const FINISH_BLOCK_MAX_BYTES = 32 * 1024;
export const OUTCOME_MAX = 200;
/** What a block's prompt shows of earlier results and of a diff. */
export const FLOW_HANDOFF_PROMPT_MAX_BYTES = 16 * 1024;
export const FLOW_DIFF_PROMPT_MAX_BYTES = 32 * 1024;
export const PREDICATE_MAX_ITEMS = 10;
/** Entries in one page of a run's replay. */
export const FLOW_REPLAY_PAGE_DEFAULT = 500;
export const FLOW_REPLAY_PAGE_MAX = 2_000;

// Workspaces (section 7)
export const SETUP_COMMAND_TIMEOUT_MS = 10 * MINUTE;
export const CHECK_COMMAND_TIMEOUT_MS = 10 * MINUTE;
export const CHECK_MAX_ROUNDS = 2;
export const CHECK_OUTPUT_TAIL_BYTES = 8 * 1024;
export const HALT_WAIT_MS = 10_000;

// Assemblies (section 22)
export const ASSEMBLY_PARTS_MAX = 12;
export const CONTRACT_MAX = 20_000;
/** Counted landing failures in a row after which a part waits for the user. */
export const LANDING_ATTEMPTS = 2;

// Advisor (section 16). A rule stays silent below its sample size.
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const ADVISOR_DEFAULT_DAYS = 7;
/** The window of an agent's record (Agents page, `earned_autonomy`), across projects. */
export const ADVISOR_RECORD_DAYS = 30;
export const ADVISOR_CACHE_MS = MINUTE;
export const ADVISOR_DISMISS_MS = 7 * DAY;
/** Dismissals kept at most; the oldest go first. */
export const ADVISOR_DISMISSED_MAX = 200;
/** Below this many finished (done) tasks the screen says "Not enough finished work yet". */
export const ADVISOR_ENOUGH_FINISHED = 5;
/** `waiting_on_you`: total waiting above this much per day of the period, over enough waits and tasks. */
export const WAITING_LIMIT_PER_DAY_MS = 20 * MINUTE;
export const WAITING_MIN_WAITS = 5;
export const WAITING_MIN_TASKS = 3;
/** `review_backlog`: this many tasks in Review now, or a median stay this long over enough tasks. */
export const REVIEW_BACKLOG_MIN_TASKS = 4;
export const REVIEW_STALE_MS = DAY;
export const REVIEW_STALE_MIN_TASKS = 3;
/** `checks_fail_first`: first check round failed in more than this share of checked tasks. */
export const CHECKS_FAIL_FIRST_SHARE = 0.5;
export const CHECKS_MIN_TASKS = 5;
/** `rework`: this many user turns on average after a finished task first reached Review. */
export const REWORK_MIN_AVERAGE_TURNS = 2;
export const REWORK_MIN_TASKS = 5;
/** `cost_outlier`: one agent's median tokens per finished task at least this multiple of another's. */
export const COST_OUTLIER_RATIO = 3;
export const COST_MIN_TASKS = 5;
/** `file_overlap`: at most this many active tasks are read, within this time. */
export const OVERLAP_MAX_TASKS = 12;
export const OVERLAP_TIMEOUT_MS = 5_000;
export const OVERLAP_FILES_SHOWN = 20;
/** `earned_autonomy`: finished tasks, permissions asked (none refused) and first-round check passes. */
export const EARNED_MIN_FINISHED = 10;
export const EARNED_MIN_PERMISSIONS = 5;
export const EARNED_MIN_CHECK_PASS_SHARE = 0.8;

// Project notes (section 20)
export const NOTE_BODY_MAX_BYTES = 2 * 1024;
export const NOTE_REFS_MAX = 20;
/** A larger referenced file is refused by note_add and never read for freshness. */
export const NOTE_REF_MAX_BYTES = 16 * 1024 * 1024;
export const NOTES_PER_PROJECT_MAX = 500;
/** Notes shown after a task session's preamble. */
export const NOTES_PROMPT_MAX_BYTES = 6 * 1024;
/** What one note_list call returns at most. */
export const NOTE_LIST_MAX_BYTES = 16 * 1024;

// Git and pull requests (section 21)
/** How often an open pull request's state is read while a window of the app is open. */
export const PULL_REQUEST_POLL_MS = MINUTE;
/** After failed reads the wait doubles, up to this. */
export const PULL_REQUEST_POLL_MAX_MS = 15 * MINUTE;
export const GITHUB_REQUEST_TIMEOUT_MS = 30_000;
export const PULL_REQUEST_BODY_MAX = 20_000;
/** The prompt, shortened to this many characters, is a new pull request's body. */
export const PULL_REQUEST_DRAFT_BODY_MAX = 2_000;
export const GITHUB_TOKEN_MAX = 1_000;
/** What a refused push shows of git's own output: its last lines, at most this many characters. */
export const PUSH_OUTPUT_MAX_LINES = 20;
export const PUSH_OUTPUT_MAX_CHARS = 2_000;

// Engines and sessions (section 5)
export const SESSION_IDLE_STOP_MS = 15 * MINUTE;
export const ENGINE_DETECT_CACHE_MS = MINUTE;

// The built-in MCP server (section 8)
/** How long an engine waits for one call to Vataha's own server, where it lets us say. */
export const MCP_TOOL_TIMEOUT_MS = 24 * 60 * MINUTE;
/** A call that runs this long sends progress, for engines that give up on a silent call. */
export const MCP_PROGRESS_INTERVAL_MS = MINUTE;

// Input caps (characters unless noted)
export const NAME_MAX = 80;
export const HANDLE_MAX = 40;
export const TITLE_MAX = 200;
export const PROMPT_MAX = 100_000;
export const MESSAGE_MAX = 100_000;
export const INSTRUCTIONS_MAX = 20_000;
export const ROOM_MESSAGE_MAX = 4_000;
export const FLOW_BRIEF_MAX_MESSAGES = 5;
export const ROOM_POST_RECIPIENTS_MAX = 20;
export const QUESTION_MAX = 2_000;
export const QUESTION_OPTIONS_MAX = 10;
export const STATUS_TEXT_MAX = 120;
export const COMMAND_MAX = 4_000;
export const PATH_MAX = 4_096;
export const EDGE_LABEL_MAX = 60;
export const SUMMARY_MAX = 8_000;

// Paging
export const PAGE_DEFAULT = 100;
export const PAGE_MAX = 500;

// Per-project limits (section 19). The defaults reproduce the constants above, so a project
// that sets nothing behaves exactly as before; `flowMaxSteps` only caps a flow's own maxSteps.
export const DEFAULT_LIMITS = {
  maxWorkingTasks: 4,
  /** Tokens per task; null is off. */
  taskTokenBudget: null as number | null,
  checkRounds: CHECK_MAX_ROUNDS,
  checkTimeoutMs: CHECK_COMMAND_TIMEOUT_MS,
  roomMaxDepth: ROOM_MAX_DEPTH,
  roomWakesPerHour: ROOM_MAX_WAKES_PER_HOUR,
  flowMaxSteps: FLOW_MAX_STEPS_LIMIT,
};
/** The values each limit accepts, inclusive. */
export const LIMIT_RANGES = {
  maxWorkingTasks: [1, 50],
  taskTokenBudget: [1_000, 1_000_000_000],
  checkRounds: [0, 10],
  checkTimeoutMs: [10_000, 120 * MINUTE],
  roomMaxDepth: [1, 50],
  roomWakesPerHour: [1, 500],
  flowMaxSteps: [1, FLOW_MAX_STEPS_LIMIT],
} as const satisfies Record<keyof typeof DEFAULT_LIMITS, readonly [number, number]>;

// Project configuration (section 19)
export const PROJECT_FILE_MAX_BYTES = 256 * 1024;
export const RULES_MAX = 100;
export const RULE_ARGV_MAX = 20;
export const COPY_FILES_PATTERNS_MAX = 50;
export const COPY_FILES_MAX_FILES = 1_000;
export const COPY_FILES_MAX_BYTES = 100 * 1024 * 1024;
export const BRANCH_TEMPLATE_MAX = 100;
export const AGENT_ENV_MAX = 50;
export const AGENT_ARGS_MAX = 50;
export const IMPORT_AGENTS_MAX = 500;
export const IMPORT_FLOWS_MAX = 200;

/** Reusable Agent skill selections and bounded discovery. */
export const AGENT_SKILLS_MAX = 50;
export const SKILL_NAME_MAX = 100;
export const SKILL_DISCOVERY_MAX = 500;

export const BUNDLE_MAX_BYTES = 2 * 1024 * 1024;
