import { z } from "zod";
import { idSchema, newProjectSchema, projectSchema } from "./contracts";
import { findHiddenChar } from "./hidden-chars";
import { revisionSchema } from "./revision";

export const cloneInputSchema = z.object({
  source: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((source) => {
      if (/\s/.test(source) || findHiddenChar(source, "command")) return false;
      if (/^git@[a-zA-Z0-9.-]+:[\w./-]+$/.test(source)) return true;
      try {
        const url = new URL(source);
        return (
          ["https:", "ssh:", "file:"].includes(url.protocol) &&
          !url.password &&
          (url.protocol === "ssh:" || !url.username) &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    }, "Use an HTTPS or SSH repository URL without passwords, or a file URL."),
  path: newProjectSchema.shape.path,
  name: newProjectSchema.shape.name,
  explainAgentId: idSchema.optional(),
});
export type CloneInput = z.infer<typeof cloneInputSchema>;
export const cloneJobSchema = z.object({
  id: idSchema,
  revision: revisionSchema,
  path: z.string(),
  state: z.enum(["cloning", "cancelling", "cancelled", "completed", "failed"]),
  progress: z.string(),
  error: z.string().nullable(),
  project: projectSchema.nullable(),
  taskId: idSchema.nullable(),
});
export type CloneJob = z.infer<typeof cloneJobSchema>;
export const cloneCancelSchema = z.object({ expectedRevision: revisionSchema });
