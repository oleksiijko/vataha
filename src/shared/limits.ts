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
