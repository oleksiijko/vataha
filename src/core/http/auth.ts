import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomHex } from "@shared/ids";

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export const tokenPath = (dataDir: string) => join(dataDir, "token");

/** The token in `<dataDir>/token`, or null when there is none yet. */
export function readToken(dataDir: string): string | null {
  const path = tokenPath(dataDir);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const token = text.trim();
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error(`${path} is not a valid token file. Delete it and start Vataha again.`);
  }
  return token;
}

/** Reads the token, creating it with mode 600 on first launch. */
export function loadOrCreateToken(dataDir: string): string {
  const path = tokenPath(dataDir);
  try {
    writeFileSync(path, `${randomHex()}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    // An existing file may have been loosened by hand.
    chmodSync(path, 0o600);
  }
  const token = readToken(dataDir);
  if (token === null) throw new Error(`${path} disappeared while Vataha was starting.`);
  return token;
}

/** Constant time; hashing first also hides the length of the expected token. */
export function tokensEqual(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function bearerToken(req: Request): string | null {
  return /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
}

export function matchesAppToken(given: string, token: string, browserToken?: string): boolean {
  return (
    tokensEqual(given, token) || (browserToken !== undefined && tokensEqual(given, browserToken))
  );
}

export function hasValidToken(req: Request, token: string, browserToken?: string): boolean {
  const given = bearerToken(req);
  return given !== null && matchesAppToken(given, token, browserToken);
}

/** Origins and Host headers the core answers to. */
export interface Allowed {
  origins: ReadonlySet<string>;
  hosts: ReadonlySet<string>;
}

/** The core's own origin on 127.0.0.1 and localhost, plus the dev UI's origin when set. */
export function allowedFor(port: number, devUiOrigin: string | null): Allowed {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([...hosts].map((host) => `http://${host}`));
  if (devUiOrigin) {
    origins.add(devUiOrigin);
    hosts.add(new URL(devUiOrigin).host);
  }
  return { origins, hosts };
}

/**
 * Refuses requests from web pages on other origins, and requests addressed to another
 * host name (DNS rebinding). Requests without an Origin header (CLI, engines) pass.
 */
export function checkOrigin(req: Request, allowed: Allowed): string | null {
  const host = req.headers.get("host");
  if (host === null || !allowed.hosts.has(host.toLowerCase())) return "Unknown host";
  const origin = req.headers.get("origin");
  if (origin !== null && !allowed.origins.has(origin)) return "Origin not allowed";
  return null;
}
