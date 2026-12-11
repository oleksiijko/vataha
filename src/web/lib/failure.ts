import { errorBodySchema } from "@shared/contracts";
import { ApiError } from "./api";

/** A failed request in the user's words; `details` is the raw text, shown only on request. */
export type Failure = { message: string; details: string | null };

export const GENERIC_FAILURE =
  "Vataha hit an error. Try again; if it keeps happening, the terminal running Vataha shows why.";

/**
 * Every failed request goes through here before it reaches the screen. A refusal the core
 * explained is shown as it is: a 4xx, or a 502, which the core sends only with a sentence for
 * the user about git, GitHub or the agent (with HTTP details available). Anything else — another 5xx, an answer that is not
 * JSON, no answer at all — becomes one calm sentence, with the raw text as details.
 */
export function describeFailure(error: unknown): Failure {
  const explained =
    error instanceof ApiError &&
    ((error.status >= 400 && error.status < 500) || error.status === 502);
  if (explained) {
    const body = errorBodySchema.safeParse(error.body);
    if (body.success)
      return {
        message: body.data.error,
        details: error.status === 502 ? `HTTP 502\n${error.message}` : null,
      };
  }
  return {
    message: GENERIC_FAILURE,
    details: error instanceof Error ? error.message : String(error),
  };
}
