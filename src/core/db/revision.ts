import { REVISION_CONFLICT } from "@shared/revision";
import { HttpError } from "../http/server";

/**
 * Call before effects, inside the write transaction or serialized action queue.
 * Persistence must advance the revision in the same transaction as the change.
 */
export function requireRevision(current: number, expected: number): void {
  if (current !== expected) throw new HttpError(409, REVISION_CONFLICT);
}
