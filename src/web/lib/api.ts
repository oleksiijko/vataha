import { errorBodySchema } from "@shared/contracts";
import type { z } from "zod";

const TOKEN_KEY = "vataha.token";
const TOKEN_IN_HASH = /(?:^#|&)token=([0-9a-f]{64})(?:&|$)/;

let token: string | null = null;

/**
 * Moves `#token=…` from the address bar into session storage (docs/ARCHITECTURE.md,
 * Security). Call once, before the router reads the location.
 */
export function initToken(): void {
  const fromHash = TOKEN_IN_HASH.exec(window.location.hash)?.[1] ?? null;
  if (fromHash) {
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
  }
  try {
    if (fromHash) sessionStorage.setItem(TOKEN_KEY, fromHash);
    token = sessionStorage.getItem(TOKEN_KEY);
  } catch {
    // Storage can be blocked; the token then lives only as long as this page.
    token = fromHash;
  }
}

export const getToken = () => token;

/** A failed request. `status` is 0 when the core could not be reached at all. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Calls the core with the token and parses the answer with `schema`. */
export async function request<S extends z.ZodType>(
  method: Method,
  path: string,
  schema: S,
  options: { body?: unknown; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const headers = new Headers({ Accept: "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const init: RequestInit = { method, headers };
  if (options.signal) init.signal = options.signal;
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  let text: string;
  try {
    response = await fetch(path, init);
    text = await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "Can't reach Vataha. Check that it is still running in your terminal.");
  }

  let data: unknown;
  try {
    data = text === "" ? null : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const body = errorBodySchema.safeParse(data);
    throw new ApiError(
      response.status,
      body.success ? body.data.error : `Vataha answered ${response.status} ${response.statusText}`,
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.error(`[api] ${method} ${path} returned an unexpected shape`, parsed.error);
    throw new ApiError(response.status, `Vataha sent an answer this page does not understand.`);
  }
  return parsed.data;
}
