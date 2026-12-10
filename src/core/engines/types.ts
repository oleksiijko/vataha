import type { CustomEngineInput, Engine, EngineChoice, EngineDriver } from "@shared/contracts";

/**
 * Built-in and custom engine definitions, their detection status and the models and modes
 * they reported. Detection never blocks a caller: `list` answers from the cache
 * (ENGINE_DETECT_CACHE_MS) and refreshes in the background. Emits `engine.updated` and
 * `engine.removed`.
 */
export interface EngineRegistry {
  list(): Engine[];
  /** The engine with its driver in use, or with `driver` when it has that one. */
  get(engineId: string, driver?: EngineDriver): Engine | null;
  /** Runs detection now for one engine, or for all. */
  refresh(engineId?: string): Promise<Engine[]>;
  /** Stores a custom engine (in settings); throws when the id is taken. */
  addCustom(input: CustomEngineInput): Engine;
  /** Throws for built-in engines and unknown ids. */
  removeCustom(engineId: string): void;
  /** Switches an engine between its drivers (stored in settings); throws for one it lacks. */
  setDriver(engineId: string, driver: EngineDriver): Engine;
  /** Caches what an engine reported for a session, for the pickers. */
  rememberChoices(
    engineId: string,
    choices: { models: EngineChoice[]; modes: EngineChoice[] },
  ): void;
}
