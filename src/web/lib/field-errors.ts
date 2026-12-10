import type { z } from "zod";
import { describeFailure } from "./failure";

/**
 * Messages keyed by form field; `form` holds what belongs to no single field, and `details`
 * the raw text behind a form error that is not the core's own words.
 */
export type FieldErrors<F extends string> = Partial<Record<F | "form" | "details", string>>;

/** The first issue of each top-level field, in the words of `rewrite` when it has some. */
export function fieldErrorsFromIssues<F extends string>(
  issues: readonly z.core.$ZodIssue[],
  fields: readonly F[],
  rewrite: Partial<Record<F, string>> = {},
): FieldErrors<F> {
  const errors: FieldErrors<F> = {};
  for (const issue of issues) {
    const key = fields.find((field) => field === issue.path[0]) ?? "form";
    if (errors[key] !== undefined) continue;
    errors[key] = (key !== "form" && rewrite[key]) || issue.message;
  }
  return errors;
}

/**
 * A refusal from the core, placed next to the field it concerns. The core writes schema
 * problems as "field: message; other: message"; other refusals are plain sentences that
 * `place` assigns to a field by what they say, or to the form.
 */
export function fieldErrorsFromApi<F extends string>(
  error: unknown,
  fields: readonly F[],
  place: (message: string) => F | null = () => null,
): FieldErrors<F> {
  const failure = describeFailure(error);
  if (failure.details !== null)
    return { form: failure.message, details: failure.details } as FieldErrors<F>;
  const errors: FieldErrors<F> = {};
  for (const part of failure.message.split("; ")) {
    const prefixed = /^([A-Za-z]+)(?:\.[\w.]+)?: (.+)$/.exec(part);
    const named = prefixed ? fields.find((field) => field === prefixed[1]) : undefined;
    const key = named ?? place(part) ?? "form";
    const text = named && prefixed?.[2] ? prefixed[2] : part;
    errors[key] = errors[key] ? `${errors[key]} ${text}` : text;
  }
  return errors;
}
