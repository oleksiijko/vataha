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
