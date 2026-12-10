import type { ExecAdapterId } from "@shared/contracts";
import { antigravityAdapter } from "./antigravity";
import { codexAdapter } from "./codex";
import { cursorAdapter } from "./cursor";
import { geminiAdapter } from "./gemini";
import type { ExecAdapter } from "./types";

export const EXEC_ADAPTERS: Record<ExecAdapterId, ExecAdapter> = {
  codex: codexAdapter,
  gemini: geminiAdapter,
  cursor: cursorAdapter,
  antigravity: antigravityAdapter,
};
