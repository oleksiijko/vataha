import { z } from "zod";
import { revisionSchema } from "./revision";

/** Off is the default: enabling this setting permits irreversible trimming of old tool output. */
export const retentionDaysSchema = z.union([z.literal("off"), z.number().int().min(1).max(3650)]);
export const databaseStatsSchema = z.object({
  revision: revisionSchema,
  retentionProblem: z.string().nullable().default(null),
  sizeBytes: z.number().int().nonnegative(),
  reclaimableBytes: z.number().int().nonnegative(),
  estimatedBytes: z.number().int().nonnegative(),
  busy: z.boolean(),
});
export type DatabaseStats = z.infer<typeof databaseStatsSchema>;
