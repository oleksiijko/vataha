// Pure helpers for assemblies (docs/ARCHITECTURE.md, section 22), shared by the core and the UI.

/**
 * A dependency cycle among the parts of one assembly, as the ids around it with the first
 * repeated at the end (`["a", "b", "a"]`), or null when there is none. Dependencies on ids
 * not in the list are ignored: whether they exist is checked elsewhere.
 */
export function dependencyCycle(
  parts: ReadonlyArray<{ id: string; dependsOn: readonly string[] }>,
): string[] | null {
  const deps = new Map(parts.map((part) => [part.id, part.dependsOn]));
  const done = new Set<string>();
  const path: string[] = [];
  const onPath = new Set<string>();

  const visit = (id: string): string[] | null => {
    if (onPath.has(id)) return [...path.slice(path.indexOf(id)), id];
    if (done.has(id)) return null;
    onPath.add(id);
    path.push(id);
    for (const dep of deps.get(id) ?? []) {
      if (!deps.has(dep)) continue;
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    path.pop();
    onPath.delete(id);
    done.add(id);
    return null;
  };

  for (const part of parts) {
    const cycle = visit(part.id);
    if (cycle) return cycle;
  }
  return null;
}
