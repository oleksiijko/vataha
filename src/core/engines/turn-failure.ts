import type { Usage } from "@shared/contracts";

/**
 * The engine could not continue the session it was asked to resume, and the failed turn left
 * nothing behind. The engine session has already forgotten that id: the next turn starts a
 * new session.
 */
export class SessionLostError extends Error {
  override readonly name = "SessionLostError";
}

/** A turn that failed after the engine reported what it had spent. */
export class TurnFailedError extends Error {
  override readonly name = "TurnFailedError";
  constructor(
    message: string,
    readonly usage: Usage,
  ) {
    super(message);
  }
}
