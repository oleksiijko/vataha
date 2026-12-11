import type { Landing, LandingsPage } from "@shared/contracts";

export const landingsKey = (assemblyId: string) => ["assembly-landings", assemblyId] as const;

/** Keep the newest revision of each entry; ids order the timeline and page cursor. */
export function mergeLandings(
  current: readonly Landing[],
  incoming: readonly Landing[],
): Landing[] {
  const byId = new Map(current.map((landing) => [landing.id, landing]));
  for (const landing of incoming) {
    const previous = byId.get(landing.id);
    if (previous && previous.revision >= landing.revision) continue;
    byId.set(landing.id, landing);
  }
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

/** A first-page refresh starts paging anew; cached live ids never prove pages connect. */
export function mergeLandingPage(
  current: LandingsPage | undefined,
  page: LandingsPage,
): LandingsPage {
  const ids = new Set(page.landings.map((landing) => landing.id));
  return {
    landings: mergeLandings(
      page.landings,
      current?.landings.filter((landing) => ids.has(landing.id)) ?? [],
    ),
    hasMore: page.hasMore,
  };
}
