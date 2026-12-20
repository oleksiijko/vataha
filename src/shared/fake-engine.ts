import { z } from "zod";

/** Git actions read by the scripted ACP engine, never by a production engine. */
export const fakeGitScriptSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("commit"),
      files: z.record(z.string().min(1), z.string()),
      message: z.string().min(1),
    })
    .strict(),
  z
    .object({
      mode: z.literal("resolve"),
      ref: z.string().min(1),
      files: z.record(z.string().min(1), z.string()),
      message: z.string().min(1),
    })
    .strict(),
]);
export type FakeGitScript = z.infer<typeof fakeGitScriptSchema>;
