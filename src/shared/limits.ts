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
export const TEAM_MIN_MEMBERS = 2;
export const TEAM_MAX_MEMBERS = 5;
export const FLOW_REMINDER_TURNS = 1;

// Workspaces (section 7)
export const SETUP_COMMAND_TIMEOUT_MS = 10 * MINUTE;
export const CHECK_COMMAND_TIMEOUT_MS = 10 * MINUTE;
export const CHECK_MAX_ROUNDS = 2;
export const CHECK_OUTPUT_TAIL_BYTES = 8 * 1024;
export const HALT_WAIT_MS = 10_000;

// Engines and sessions (section 5)
export const SESSION_IDLE_STOP_MS = 15 * MINUTE;
export const ENGINE_DETECT_CACHE_MS = MINUTE;

// Input caps (characters unless noted)
export const NAME_MAX = 80;
export const HANDLE_MAX = 40;
export const TITLE_MAX = 200;
export const PROMPT_MAX = 100_000;
export const MESSAGE_MAX = 100_000;
export const INSTRUCTIONS_MAX = 20_000;
export const ROOM_MESSAGE_MAX = 4_000;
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
