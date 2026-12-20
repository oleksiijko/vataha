import { z } from "zod";
import { idSchema, sendMessageSchema } from "./contracts";
import { revisionSchema } from "./revision";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_FOLDER = ".vataha-attachments";

export const promptInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    text: sendMessageSchema.shape.text,
  })
  .strict();
export const savedPromptSchema = promptInputSchema.extend({
  id: idSchema,
  revision: revisionSchema,
});
export type SavedPrompt = z.infer<typeof savedPromptSchema>;
export const promptPatchSchema = promptInputSchema.extend({ expectedRevision: revisionSchema });
export const commandSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^\s/]+$/),
  description: z.string().max(4000),
});
export const commandsSchema = z.array(commandSchema).max(500);
export type ComposerCommand = z.infer<typeof commandSchema>;
export const sentHistorySchema = z.object({
  messages: z.array(
    z.object({ id: idSchema, text: z.string(), seq: z.number(), createdAt: z.number() }),
  ),
  before: z.number().nullable(),
});
export const fileInputSchema = z.object({ path: z.string().min(1).max(4096) }).strict();
export const uploadInputSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: filenames must exclude controls on every platform
      .regex(/^[^/\\\x00-\x1f"<>:|?*]+$/)
      .refine(
        (name) =>
          !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
        "Choose a portable filename.",
      ),
    data: z
      .string()
      .max(14_000_000)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
    expectedRevision: revisionSchema,
  })
  .strict();
export const uploadedFileSchema = z.object({ path: z.string(), name: z.string() });
