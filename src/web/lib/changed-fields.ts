/**
 * The fields of `edited` that differ from `base`, the values an editor was filled from.
 * Saving only these leaves alone a field that another window changed meanwhile.
 */
export function changedFields<T extends Record<string, unknown>>(edited: T, base: T): Partial<T> {
  const changed: Partial<T> = {};
  for (const key of Object.keys(edited) as (keyof T)[]) {
    if (!Object.is(edited[key], base[key])) changed[key] = edited[key];
  }
  return changed;
}
