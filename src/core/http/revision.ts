import { REVISION_CONFLICT } from "@shared/revision";
import { HttpError } from "./server";

/** Call inside the write transaction, before changing anything. */
export function requireRevision(current: number, expected: number): void {
  if (current !== expected) throw new HttpError(409, REVISION_CONFLICT);
}
