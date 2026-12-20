import { z } from "zod";
import { idSchema, turnOriginSchema } from "./contracts";

/** Durable engine input, distinct from the optional message displayed in the chat. */
export const sessionPromptSchema = z
  .object({
    text: z.string(),
    origin: turnOriginSchema,
    wakeDepth: z.number().int().nonnegative().optional(),
    /** Wake prompts display a room digest and coalesce by room while queued. */
    digest: z
      .object({ roomId: idSchema, messageIds: z.array(z.number().int().positive()) })
      .optional(),
    /** Omitted shows text; a string shows that message; null adds no user message. */
    shown: z.string().nullable().optional(),
  })
  .strict();
export type PromptInput = z.infer<typeof sessionPromptSchema>;

/** Internal dispatch journal; parsed after decoding the database's JSON columns. */
export const sessionDispatchSchema = z.object({
  id: z.number().int().positive(),
  dispatchId: idSchema,
  itemId: idSchema.nullable(),
  input: sessionPromptSchema,
  state: z.enum(["queued", "prepared", "sending"]),
  held: z.boolean(),
  turnId: idSchema.nullable(),
  lead: z.string().nullable(),
  texts: z.array(z.string()).min(1).nullable(),
  questionId: idSchema.nullable(),
});
