import type {
  CustomEngineInput,
  Engine,
  EngineAccountPatch,
  EngineChoice,
  EngineDriver,
  NewEngineAccount,
} from "@shared/contracts";
import type { EngineQuota } from "@shared/quota";

/**
 * Built-in and custom engine definitions, their detection status and the models and modes
 * they reported. Detection never blocks a caller: `list` answers from the cache
 * (ENGINE_DETECT_CACHE_MS) and refreshes in the background. Emits `engine.updated` and
 * `engine.removed`.
 */
export interface EngineRegistry {
  list(): Engine[];
  setEnabled(engineId: string, enabled: boolean, expectedRevision: number): Engine;
  rememberQuota(engineId: string, quota: EngineQuota, expectedRevision: number): void;
  downloadAdapter(engineId: string): Engine;
  /** Refuses an account whose private root is missing, redirected or shared. */
  validateAccount(engineId: string): void;
  /** The engine with its driver in use, or with `driver` when it has that one. */
  get(engineId: string, driver?: EngineDriver): Engine | null;
  /** Runs detection now for one engine, or for all. */
  refresh(engineId?: string): Promise<Engine[]>;
  refreshModels(engineId: string): Promise<Engine>;
  dispose(): Promise<void>;
  addAccount(input: NewEngineAccount): Engine;
  updateAccount(engineId: string, patch: EngineAccountPatch): Engine;
  removeAccount(engineId: string, expectedRevision: number): void;
  /** Stores a custom engine (in settings); throws when the id is taken. */
  addCustom(input: CustomEngineInput): Engine;
  /** Throws for built-in engines and unknown ids. */
  removeCustom(engineId: string, expectedRevision: number): void;
  /** Switches an engine between its drivers (stored in settings); throws for one it lacks. */
  setDriver(engineId: string, driver: EngineDriver, expectedRevision: number): Engine;
  /** Caches what an engine reported for a session, for the pickers. */
  rememberChoices(
    engineId: string,
    choices: { models: EngineChoice[]; modes: EngineChoice[] },
    expectedRevision?: number,
  ): void;
}
