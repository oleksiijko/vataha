import { z } from "zod";
import { AT_TOKEN_MAX_LEN, MAX_REFERENCE_CHECKS } from "./at-refs";
import { idSchema, sendMessageSchema } from "./contracts";
import { revisionSchema } from "./revision";

export const MAX_SAVED_MESSAGES = 100;
const messageText = sendMessageSchema.shape.text;
export const savedMessageSchema = z.object({
  id: idSchema,
  text: messageText,
  createdAt: z.number(),
});
export const savedMessagesSchema = z.object({
  revision: revisionSchema,
  messages: z.array(savedMessageSchema).max(MAX_SAVED_MESSAGES),
});
export type SavedMessages = z.infer<typeof savedMessagesSchema>;
export const savedMessageActionSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("add"), text: messageText, expectedRevision: revisionSchema })
    .strict(),
  z
    .object({
      action: z.literal("edit"),
      id: idSchema,
      text: messageText,
      expectedRevision: revisionSchema,
    })
    .strict(),
  z
    .object({ action: z.literal("delete"), id: idSchema, expectedRevision: revisionSchema })
    .strict(),
  z.object({ action: z.literal("send"), id: idSchema, expectedRevision: revisionSchema }).strict(),
  z
    .object({
      action: z.literal("reorder"),
      order: z.array(idSchema).max(MAX_SAVED_MESSAGES),
      expectedRevision: revisionSchema,
    })
    .strict(),
]);
export type SavedMessageAction = z.infer<typeof savedMessageActionSchema>;
export const referenceFilesSchema = z.object({
  paths: z.array(z.string()),
  truncated: z.boolean(),
});
export const referenceCheckSchema = z
  .object({ paths: z.array(z.string().max(AT_TOKEN_MAX_LEN)).max(MAX_REFERENCE_CHECKS) })
  .strict();
export const referenceResultSchema = z.object({
  valid: z.array(z.string()),
  unresolved: z.array(z.string()),
});

export const taskMessageSchema = sendMessageSchema
  .extend({ expectedRevision: revisionSchema })
  .strict();
export type TaskMessage = z.infer<typeof taskMessageSchema>;
