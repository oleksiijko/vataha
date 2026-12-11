import type {
  ApproveAssemblyPart,
  Assembly,
  AssemblyPartPatch,
  AssemblyPatch,
} from "@shared/contracts";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict } from "@/lib/data";

export type PartAction =
  | Parameters<typeof api.assemblies.partAction>[2]
  | { approve: ApproveAssemblyPart }
  | { exclude: Pick<AssemblyPatch, "expectedRevision"> }
  | AssemblyPartPatch;

/** Owned by the page: pending actions and refusals outlive the Integration tab. */
export function usePartActions(assemblyId: string) {
  const pending = useRef(new Set<string>());
  const [states, setStates] = useState<Record<string, { busy: boolean; error: unknown }>>({});
  async function perform(partId: string, action: PartAction) {
    if (pending.current.has(partId)) return { ok: false as const, error: null };
    pending.current.add(partId);
    setStates((current) => ({ ...current, [partId]: { busy: true, error: null } }));
    try {
      let assembly: Assembly;
      if (typeof action === "string")
        assembly = await api.assemblies.partAction(assemblyId, partId, action);
      else if ("exclude" in action)
        assembly = await api.assemblies.excludePart(assemblyId, partId, action.exclude);
      else if ("approve" in action)
        assembly = await api.assemblies.approvePart(assemblyId, partId, action.approve);
      else assembly = await api.assemblies.updatePart(assemblyId, partId, action);
      applyLocally({ t: "assembly.updated", assembly });
      setStates((current) => ({ ...current, [partId]: { busy: false, error: null } }));
      return { ok: true as const };
    } catch (error) {
      setStates((current) => ({ ...current, [partId]: { busy: false, error } }));
      await reloadAfterConflict(error, queryClient, {});
      return { ok: false as const, error };
    } finally {
      pending.current.delete(partId);
    }
  }
  return { states, perform };
}
export type PartActions = ReturnType<typeof usePartActions>;
