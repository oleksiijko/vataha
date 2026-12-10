import { errorBodySchema } from "@shared/contracts";
import { ApiError } from "./api";

/** A failed request in the user's words; `details` is the raw text, shown only on request. */
export type Failure = { message: string; details: string | null };

export const GENERIC_FAILURE =
  "Vataha hit an error. Try again; if it keeps happening, the terminal running Vataha shows why.";

/**
 * Every failed request goes through here before it reaches the screen. A refusal the core
 * explained (a 4xx with a message) is shown as it is; anything else — a 5xx, an answer that
 * is not JSON, no answer at all — becomes one calm sentence, with the raw text as details.
 */
export function describeFailure(error: unknown): Failure {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    const body = errorBodySchema.safeParse(error.body);
    if (body.success) return { message: body.data.error, details: null };
  }
  return {
    message: GENERIC_FAILURE,
    details: error instanceof Error ? error.message : String(error),
  };
}
