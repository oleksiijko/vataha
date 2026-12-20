import { errorBodySchema } from "@shared/contracts";
import type { z } from "zod";

/** CLI traffic uses the same authenticated HTTP contract as the browser. */
export function createApiClient(port: number, token: string, signal?: AbortSignal) {
  return async <T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    revision?: number,
  ): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(revision === undefined ? {} : { "If-Match": String(revision) }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(120_000)])
          : AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new Error(
        "Could not reach the Vataha core. Run vataha start --no-open, then retry. A write may have completed; check its state before retrying.",
        { cause: error },
      );
    }
    const data: unknown = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      const parsed = errorBodySchema.safeParse(data);
      throw new Error(
        parsed.success ? parsed.data.error : `Core request failed (HTTP ${response.status}).`,
      );
    }
    return schema.parse(data);
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;
