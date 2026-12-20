import { z } from "zod";
import { revisionSchema } from "./revision";

export const AUTO_RESUME_MAX = 3;
export const providerLimitSchema = z.object({ resetAt: z.number().int().nonnegative().nullable() });
export type ProviderLimit = z.infer<typeof providerLimitSchema>;
export const autoResumeSchema = z.object({
  at: z.number().int().nonnegative().nullable(),
  attempts: z.number().int().min(0).max(AUTO_RESUME_MAX),
  source: z.enum(["provider", "delay"]),
  stopped: z.enum(["cancelled", "disabled", "exhausted", "failed"]).nullable(),
});
export const providerResumeSettingsSchema = z
  .object({
    enabled: z.boolean(),
    delaySeconds: z.number().int().min(10).max(3600),
    revision: revisionSchema,
  })
  .strict();
export const DEFAULT_PROVIDER_RESUME = { enabled: true, delaySeconds: 120, revision: 0 };
export type ProviderResumeSettings = z.infer<typeof providerResumeSettingsSchema>;

const limitDetailsSchema = z.object({
  resetAt: z.iso
    .datetime({ offset: true })
    .transform(Date.parse)
    .pipe(z.number().int().nonnegative())
    .optional(),
  retryAfter: z.number().finite().nonnegative().max(31_536_000).optional(),
});

/** Only explicit delays or timezone-qualified reset dates; never infer "tomorrow" or "5pm". */
export function providerLimit(
  message: string,
  data?: unknown,
  now = Date.now(),
): ProviderLimit | null {
  if (
    !/rate[ _-]?limit|usage[ _-]?limit|too many requests|\b429\b|quota (?:exceeded|exhausted)|usage (?:cap|exceeded)/i.test(
      message,
    )
  )
    return null;
  const details = limitDetailsSchema.safeParse(data);
  if (details.success) {
    if (details.data.resetAt !== undefined) return { resetAt: details.data.resetAt };
    if (details.data.retryAfter !== undefined)
      return { resetAt: Math.ceil(now + details.data.retryAfter * 1000) };
  }
  const date =
    /(?:resets?(?: at)?|retry at)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i.exec(
      message,
    )?.[1];
  if (date && z.iso.datetime({ offset: true }).safeParse(date).success && Date.parse(date) >= 0)
    return { resetAt: Date.parse(date) };
  const delay =
    /(?:retry[ -]after\s*[:=]?|try again in)\s*(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m)\b/i.exec(
      message,
    );
  if (delay?.[1] && delay[2]) {
    const milliseconds = Number(delay[1]) * (/^m/i.test(delay[2]) ? 60_000 : 1000);
    if (milliseconds <= 31_536_000_000) return { resetAt: Math.ceil(now + milliseconds) };
  }
  return { resetAt: null };
}
