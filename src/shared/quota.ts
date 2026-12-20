import { z } from "zod";

// Public, non-secret fields of ACP 2.14's QuotaStatusResponse. Unknown metadata is discarded.
export const quotaSnapshotSchema = z.object({
  pools: z.array(
    z.object({
      poolId: z.string(),
      label: z.string().nullish(),
      description: z.string().nullish(),
      state: z.string().nullish(),
      meters: z.array(
        z.object({
          meterId: z.string(),
          label: z.string().nullish(),
          usedPercent: z.number().nullish(),
          used: z.number().nullish(),
          limit: z.number().nullish(),
          remaining: z.number().nullish(),
          unit: z.string().nullish(),
          window: z.string().nullish(),
          resetsAt: z.string().nullish(),
          status: z.string().nullish(),
        }),
      ),
    }),
  ),
});
export const engineQuotaSchema = quotaSnapshotSchema.extend({
  checkedAt: z.number().int().nonnegative(),
});
export type EngineQuota = z.infer<typeof engineQuotaSchema>;

// Codex CLI app-server v2 GetAccountRateLimitsResponse. Only the default bucket
// describes normal Codex usage. Discard account identifiers and billing metadata.
const codexWindow = z
  .object({
    usedPercent: z.number().min(0),
    resetsAt: z.number().int().nonnegative().max(8640000000000).nullish(),
    windowDurationMins: z.number().int().positive().nullish(),
  })
  .nullish();
const codexLimits = z.object({
  rateLimits: z.object({ primary: codexWindow, secondary: codexWindow }),
});

export function codexQuota(response: unknown, checkedAt: number): EngineQuota | null {
  const parsed = codexLimits.safeParse(response);
  if (!parsed.success) return null;
  const meters = (["primary", "secondary"] as const).flatMap((meterId) => {
    const window = parsed.data.rateLimits[meterId];
    if (!window) return [];
    const minutes = window.windowDurationMins;
    return [
      {
        meterId,
        label:
          minutes && minutes % 60 === 0 ? `${minutes / 60}h` : minutes ? `${minutes}m` : meterId,
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt == null ? null : new Date(window.resetsAt * 1000).toISOString(),
      },
    ];
  });
  return meters.length ? { checkedAt, pools: [{ poolId: "codex", label: "Codex", meters }] } : null;
}

const WARNING_PERCENT = 80;
const MAX_QUOTA_AGE_MS = 30 * 60_000;

export function quotaWarning(quota: EngineQuota, now: number) {
  if (now - quota.checkedAt > MAX_QUOTA_AGE_MS || quota.checkedAt > now) return null;
  let result: {
    poolId: string;
    meterId: string;
    label: string;
    percent: number;
    resetsAt: number | null;
  } | null = null;
  for (const pool of quota.pools) {
    for (const meter of pool.meters) {
      const resetsAt = meter.resetsAt ? Date.parse(meter.resetsAt) : null;
      if (resetsAt !== null && (!Number.isFinite(resetsAt) || resetsAt <= now)) continue;
      const percent =
        meter.usedPercent ??
        (meter.used != null && meter.limit && meter.limit > 0
          ? (meter.used / meter.limit) * 100
          : null);
      if (
        percent == null ||
        !Number.isFinite(percent) ||
        percent < WARNING_PERCENT ||
        (result && result.percent >= percent)
      )
        continue;
      result = {
        poolId: pool.poolId,
        meterId: meter.meterId,
        label: meter.label ?? meter.window ?? meter.meterId,
        percent,
        resetsAt,
      };
    }
  }
  return result;
}
