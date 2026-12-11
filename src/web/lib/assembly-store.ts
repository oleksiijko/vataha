import type { Landing, LandingsPage } from "@shared/contracts";

export const landingsKey = (assemblyId: string) => ["assembly-landings", assemblyId] as const;

/** Landings have lifecycle timestamps, not updatedAt. Never regress an ended or started entry. */
export function mergeLandings(
  current: readonly Landing[],
  incoming: readonly Landing[],
): Landing[] {
  const byId = new Map(current.map((landing) => [landing.id, landing]));
  for (const landing of incoming) {
    const previous = byId.get(landing.id);
    if (previous) {
      if (previous.endedAt !== null && landing.endedAt === null) continue;
      if (previous.startedAt !== null && landing.startedAt === null && landing.endedAt === null)
        continue;
      const before = previous.endedAt ?? previous.startedAt ?? previous.createdAt;
      const after = landing.endedAt ?? landing.startedAt ?? landing.createdAt;
      if (before > after) continue;
    }
    byId.set(landing.id, landing);
  }
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

/** Refetches keep loaded history only when the newest page connects to it. */
export function mergeLandingPage(
  current: LandingsPage | undefined,
  page: LandingsPage,
): LandingsPage {
  if (!current?.landings.length) return page;
  const oldestFetched = page.landings.at(-1)?.id ?? Number.POSITIVE_INFINITY;
  const newestLoaded = current.landings[0]?.id ?? 0;
  if (page.hasMore && oldestFetched > newestLoaded) return page;
  return {
    landings: mergeLandings(current.landings, page.landings),
    hasMore: page.hasMore && current.hasMore,
  };
}
