import type { FlatValue, Predicate, PredicateOp } from "@shared/contracts";
export const COMPARISONS: Record<PredicateOp, string> = {
  "==": "is",
  "!=": "is not",
  "<": "is less than",
  ">": "is greater than",
  contains: "contains",
};
export type ValueKind = "text" | "number" | "boolean" | "empty";
export function predicateValue(kind: ValueKind, text: string): FlatValue | undefined {
  switch (kind) {
    case "text":
      return text;
    case "boolean":
      return text === "true" ? true : text === "false" ? false : undefined;
    case "empty":
      return null;
    case "number":
      return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : undefined;
  }
}
export function valueKind(value: FlatValue): ValueKind {
  return value === null
    ? "empty"
    : typeof value === "boolean"
      ? "boolean"
      : typeof value === "number"
        ? "number"
        : "text";
}
export function predicateSentence(predicate: Predicate): string {
  if ("all" in predicate) return predicate.all.map(predicateSentence).join(" and ");
  if ("any" in predicate) return predicate.any.map(predicateSentence).join(" or ");
  if (predicate.field === "exitCode" && predicate.op === "==" && predicate.value === 0)
    return "tests passed";
  if (predicate.field === "outcome" && predicate.op === "==" && predicate.value === "approved")
    return "approved";
  const field =
    predicate.field === "outcome"
      ? "the outcome"
      : predicate.field === "exitCode"
        ? "the exit code"
        : predicate.field.slice(5);
  return `${field} ${COMPARISONS[predicate.op]} ${predicate.value === null ? "empty" : String(predicate.value)}`;
}
