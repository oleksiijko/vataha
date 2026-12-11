import { describe, expect, test } from "bun:test";
import { ApiError } from "./api";
import { describeFailure, GENERIC_FAILURE } from "./failure";
import { fieldErrorsFromApi } from "./field-errors";

describe("fieldErrorsFromApi", () => {
  test("a 5xx is the calm sentence with the raw text as details, under no field", () => {
    const raw = "SqliteError: database is locked at Statement.run (src/core/db/tasks.ts:211)";
    expect(fieldErrorsFromApi(new ApiError(500, raw, { error: raw }), ["prompt"])).toEqual({
      form: GENERIC_FAILURE,
      details: raw,
    });
  });

  test("a 4xx still lands next to its field", () => {
    const error = new ApiError(400, "prompt: Too long", { error: "prompt: Too long" });
    expect(fieldErrorsFromApi(error, ["prompt"])).toEqual({ prompt: "Too long" });
  });
});

describe("describeFailure", () => {
  test("a refusal the core explained is shown as it is", () => {
    const error = new ApiError(409, "Nothing is running.", { error: "Nothing is running." });
    expect(describeFailure(error)).toEqual({ message: "Nothing is running.", details: null });
  });

  test("a 502 is the core's sentence about git, GitHub or the agent, shown as it is", () => {
    const sentence =
      "GitHub did not accept the token. Sign in again with `gh auth login`, or save a new token in Settings.";
    expect(describeFailure(new ApiError(502, sentence, { error: sentence }))).toEqual({
      message: sentence,
      details: null,
    });
    // A 502 that is not the core's (a proxy's page) is still the calm sentence.
    expect(describeFailure(new ApiError(502, "Bad Gateway")).message).toBe(GENERIC_FAILURE);
  });

  test("a 5xx never shows its raw text outside the details", () => {
    const raw =
      "SqliteError: database is locked (SQLITE_BUSY) at Statement.run (src/core/db/tasks.ts:211)";
    const failure = describeFailure(new ApiError(500, raw, { error: raw }));
    expect(failure.message).toBe(GENERIC_FAILURE);
    expect(failure.details).toContain("SQLITE_BUSY");
  });

  test("an answer that is not JSON, no answer, and a client error are all the calm sentence", () => {
    for (const error of [
      new ApiError(500, "Vataha answered 500 Internal Server Error"),
      new ApiError(404, "Vataha answered 404 Not Found"),
      new ApiError(0, "Can't reach Vataha. Check that it is still running in your terminal."),
      new TypeError("x is undefined"),
    ]) {
      const failure = describeFailure(error);
      expect(failure.message).toBe(GENERIC_FAILURE);
      expect(failure.details).toContain(error.message);
    }
  });
});
