import { REVISION_CONFLICT, revisionSchema } from "@shared/revision";
import { HttpError } from "../http/server";

/** Check and obtain the next revision inside the write transaction, before changing anything. */
export function requireRevision(current: number, expected: number): number {
  if (current !== expected) throw new HttpError(409, REVISION_CONFLICT);
  return revisionSchema.parse(current + 1);
}
