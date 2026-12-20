import { expect, test } from "bun:test";
import { codexQuota, type EngineQuota, quotaWarning } from "./quota";

const now = Date.parse("2026-01-01T00:00:00Z");
const quota: EngineQuota = {
  checkedAt: now,
  pools: [
    {
      poolId: "user",
      meters: [
        { meterId: "daily", usedPercent: 79 },
        { meterId: "weekly", usedPercent: 80, resetsAt: new Date(now + 60000).toISOString() },
      ],
    },
  ],
};

test("quota warnings need current data and stop at the actual reset time", () => {
  expect(quotaWarning(quota, now)?.meterId).toBe("weekly");
  expect(quotaWarning(quota, now + 60000)).toBeNull();
  expect(quotaWarning({ ...quota, checkedAt: now - 3600000 }, now)).toBeNull();
  expect(
    quotaWarning(
      {
        checkedAt: now,
        pools: [
          { poolId: "p", meters: [{ meterId: "a" }, { meterId: "b", used: 84, limit: 100 }] },
        ],
      },
      now,
    )?.percent,
  ).toBe(84);
  expect(
    quotaWarning(
      {
        checkedAt: now,
        pools: [
          {
            poolId: "p",
            meters: [
              { meterId: "a", usedPercent: 79 },
              { meterId: "b", used: 45, limit: 0 },
            ],
          },
        ],
      },
      now,
    ),
  ).toBeNull();
});

test("Codex converts reset seconds and keeps only meter data", () => {
  const snapshot = codexQuota(
    {
      accountId: "do-not-show",
      rateLimits: {
        primary: { usedPercent: 85, resetsAt: now / 1000 + 60, windowDurationMins: 300 },
        secondary: null,
      },
    },
    now,
  );
  expect(JSON.stringify(snapshot)).not.toContain("do-not-show");
  expect(snapshot && quotaWarning(snapshot, now)).toMatchObject({
    percent: 85,
    resetsAt: now + 60000,
  });
  expect(codexQuota({ rateLimits: { primary: { usedPercent: "bad" } } }, now)).toBeNull();
  expect(codexQuota({ rateLimits: { primary: null, secondary: null } }, now)).toBeNull();
});
