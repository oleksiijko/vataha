import type { Usage } from "@shared/contracts";

/**
 * The engine could not continue the session it was asked to resume, and the failed turn left
 * nothing behind. The engine session has already forgotten that id: the next turn starts a
 * new session.
 */
export class SessionLostError extends Error {
  override readonly name = "SessionLostError";
}

/** A failed turn, with usage and whether the engine returned a terminal response. */
export class TurnFailedError extends Error {
  override readonly name = "TurnFailedError";
  constructor(
    message: string,
    readonly usage: Usage | null,
    readonly acknowledged = false,
  ) {
    super(message);
  }
}
