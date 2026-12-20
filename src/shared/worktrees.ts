import { z } from "zod";
import { idSchema } from "./contracts";
import { revisionSchema } from "./revision";

export const worktreeSchema = z.object({
  projectId: idSchema,
  projectName: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  taskId: idSchema.nullable(),
  taskTitle: z.string().nullable(),
  state: z.enum(["main", "task", "orphaned", "external", "missing"]),
  size: z.number().nonnegative().nullable(),
  problem: z.string().nullable(),
  removable: z.boolean(),
  revision: revisionSchema,
});
export type Worktree = z.infer<typeof worktreeSchema>;
export const worktreeActionSchema = z.object({
  projectId: idSchema,
  path: z.string(),
  expectedRevision: revisionSchema,
  expectedHead: z.string().nullable(),
  expectedBranch: z.string().nullable(),
});
export type WorktreeAction = z.infer<typeof worktreeActionSchema>;
