import { z } from "zod";

export const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const revisionHeaderSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(revisionSchema);
export const revisionInputSchema = z.object({ expectedRevision: revisionSchema }).strict();
export const REVISION_CONFLICT = "This changed since you opened it. Reload to see the latest.";
