import { LIMIT_KEYS, type LimitKey, type LimitsInput } from "@shared/config";

export function limitsDraft(limits: LimitsInput): Record<LimitKey, string> {
  return Object.fromEntries(
    LIMIT_KEYS.map((key) => {
      const value = limits[key];
      return [
        key,
        value === undefined || value === null
          ? ""
          : String(key === "checkTimeoutMs" ? value / 1000 : value),
      ];
    }),
  ) as Record<LimitKey, string>;
}

/** Empty fields restore defaults; timeout is shown in seconds and sent in milliseconds. */
export function limitEdits(draft: Record<LimitKey, string>, base: LimitsInput): LimitsInput {
  const original = limitsDraft(base);
  const patch: LimitsInput = {};
  for (const key of LIMIT_KEYS) {
    if (draft[key] === original[key]) continue;
    if (draft[key].trim() === "") {
      patch[key] = undefined;
      continue;
    }
    patch[key] = Number(draft[key]) * (key === "checkTimeoutMs" ? 1000 : 1);
  }
  return patch;
}
