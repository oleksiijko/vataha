// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// The predicate language of condition and loop blocks (docs/ARCHITECTURE.md, section 10).
// Strict: a predicate that cannot be decided never guesses, and a part that cannot be
// decided makes the whole predicate undecidable, so no branch is ever taken because the
// part that failed happened to be outvoted.

import type { FlatValue, FlowHandoff, Predicate } from "@shared/contracts";

export type Decided = { ok: true; value: boolean } | { ok: false; error: string };

type Read = { ok: true; value: FlatValue } | { ok: false; error: string };

function typeName(v: FlatValue): string {
  if (v === null) return "empty";
  return typeof v === "string" ? "text" : typeof v === "number" ? "a number" : "true/false";
}

/** The value a field names in the one result before the block. */
function read(field: string, input: FlowHandoff): Read {
  let value: FlatValue | undefined;
  if (field === "outcome") value = input.outcome ?? undefined;
  else if (field === "exitCode") value = input.exitCode ?? undefined;
  else {
    const key = field.slice("data.".length);
    const data = input.data ?? null;
    value = data !== null && Object.hasOwn(data, key) ? data[key] : undefined;
  }
  if (value === undefined || value === null) return { ok: false, error: `${field} is missing` };
  return { ok: true, value };
}

function compare(p: Extract<Predicate, { field: string }>, input: FlowHandoff): Decided {
  const left = read(p.field, input);
  if (!left.ok) return left;
  const l = left.value;
  const r = p.value;
  const right = JSON.stringify(r);
  switch (p.op) {
    case "contains":
      if (typeof l === "string" && typeof r === "string") return { ok: true, value: l.includes(r) };
      return { ok: false, error: `${p.field} (${typeName(l)}) can't contain ${right}` };
    case "<":
    case ">":
      if (typeof l === "number" && typeof r === "number") {
        return { ok: true, value: p.op === "<" ? l < r : l > r };
      }
      return { ok: false, error: `${p.field} (${typeName(l)}) and ${right} can't be ordered` };
    case "==":
    case "!=":
      if (r !== null && typeof l !== typeof r) {
        return { ok: false, error: `${p.field} is ${typeName(l)} but ${right} is ${typeName(r)}` };
      }
      return { ok: true, value: (l === r) === (p.op === "==") };
  }
}

/**
 * Decides `p` on the results of the block before. That must be exactly one result: a team
 * hands on several, and which of them a field means would be a guess.
 */
export function evaluatePredicate(p: Predicate, inputs: readonly FlowHandoff[]): Decided {
  if ("all" in p || "any" in p) {
    const list = "all" in p ? p.all : p.any;
    const results: boolean[] = [];
    for (const item of list) {
      const r = evaluatePredicate(item, inputs);
      if (!r.ok) return r;
      results.push(r.value);
    }
    return { ok: true, value: "all" in p ? results.every(Boolean) : results.some(Boolean) };
  }
  const [input, ...more] = inputs;
  if (!input) return { ok: false, error: "no block before it has handed on a result" };
  if (more.length > 0) {
    return { ok: false, error: `the block before it handed on ${inputs.length} results, not one` };
  }
  return compare(p, input);
}

/** The predicate as one line for the user. */
export function predicateText(p: Predicate): string {
  const part = (q: Predicate) => ("field" in q ? predicateText(q) : `(${predicateText(q)})`);
  if ("all" in p) return p.all.map(part).join(" and ");
  if ("any" in p) return p.any.map(part).join(" or ");
  return `${p.field} ${p.op} ${JSON.stringify(p.value)}`;
}
