import type { Assembly, Landing, LandingsPage } from "@shared/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { landingsKey, mergeLandingPage, mergeLandings } from "./assembly-store";
import { useStateQuery } from "./data";
import { subscribe } from "./live";

const LANDINGS_PAGE_SIZE = 30;

/** Read an archived card too; the live state lists only open assemblies. */
export function useAssembly(taskId: string) {
  const client = useQueryClient();
  const state = useStateQuery();
  const live = state.data?.assemblies.find((assembly) => assembly.taskId === taskId);
  const query = useQuery({
    queryKey: ["assembly", taskId],
    queryFn: async ({ signal }) => {
      const incoming = await api.assemblies.get(taskId, signal);
      const cached = client.getQueryData<Assembly>(["assembly", taskId]);
      return cached && cached.revision > incoming.revision ? cached : incoming;
    },
    refetchOnMount: "always",
  });
  const fetched = query.data;
  const assembly = live && (!fetched || live.revision >= fetched.revision) ? live : fetched;
  return { ...query, data: assembly };
}

/** Pages and frames share the cache, including frames received during an HTTP read. */
export function useLandings(assemblyId: string) {
  const client = useQueryClient();
  const key = landingsKey(assemblyId);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const frames: Landing[] = [];
      const stop = subscribe((frame) => {
        if (frame.t === "landing.updated" && frame.landing.assemblyId === assemblyId)
          frames.push(frame.landing);
      });
      try {
        const page = await api.assemblies.landings(
          assemblyId,
          { limit: LANDINGS_PAGE_SIZE },
          signal,
        );
        const merged = mergeLandingPage(client.getQueryData<LandingsPage>(key), page);
        return { ...merged, landings: mergeLandings(merged.landings, frames) };
      } finally {
        stop();
      }
    },
    refetchOnMount: "always",
  });
  const older = useMutation({
    mutationFn: async () => {
      const current = client.getQueryData<LandingsPage>(key);
      const before = current?.landings.at(-1)?.id;
      if (!current?.hasMore || before === undefined) return;
      const page = await api.assemblies.landings(assemblyId, { before, limit: LANDINGS_PAGE_SIZE });
      client.setQueryData<LandingsPage>(key, (latest) =>
        latest?.landings.at(-1)?.id === before
          ? {
              landings: mergeLandings(latest.landings, page.landings),
              hasMore: page.hasMore,
            }
          : latest,
      );
    },
  });
  return { ...query, older };
}
