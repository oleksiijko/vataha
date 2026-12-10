import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, rmSync, statSync, writeFileSync } from "node:fs";
import { makeTempDir } from "../testing";
import {
  allowedFor,
  checkOrigin,
  hasValidToken,
  loadOrCreateToken,
  readToken,
  tokenPath,
  tokensEqual,
} from "./auth";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}

const mode = (path: string) => statSync(path).mode & 0o777;
/** Windows has no POSIX modes; the token file is protected by the user's profile there. */
const POSIX = process.platform !== "win32";

describe("token file", () => {
  test("is created once with mode 600 and reused", () => {
    const dir = tempDir();
    expect(readToken(dir)).toBeNull();
    const token = loadOrCreateToken(dir);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    if (POSIX) expect(mode(tokenPath(dir))).toBe(0o600);
    expect(loadOrCreateToken(dir)).toBe(token);
  });

  test("a loosened file is tightened back to 600", () => {
    const dir = tempDir();
    loadOrCreateToken(dir);
    chmodSync(tokenPath(dir), 0o644);
    const token = loadOrCreateToken(dir);
    expect(readToken(dir)).toBe(token);
    if (POSIX) expect(mode(tokenPath(dir))).toBe(0o600);
  });

  test("a damaged file is reported, not silently replaced", () => {
    const dir = tempDir();
    writeFileSync(tokenPath(dir), "not a token\n", { mode: 0o600 });
    expect(() => loadOrCreateToken(dir)).toThrow(/not a valid token file/);
  });
});

describe("token comparison", () => {
  const token = "a".repeat(64);

  test("accepts only the exact token, whatever the length of the guess", () => {
    expect(tokensEqual(token, token)).toBe(true);
    expect(tokensEqual(`${token}x`, token)).toBe(false);
    expect(tokensEqual("", token)).toBe(false);
    expect(tokensEqual("b".repeat(64), token)).toBe(false);
  });

  test("reads the bearer header", () => {
    const req = (authorization?: string) =>
      new Request("http://127.0.0.1/api/state", {
        headers: authorization ? { authorization } : {},
      });
    expect(hasValidToken(req(), token)).toBe(false);
    expect(hasValidToken(req(`Bearer ${"b".repeat(64)}`), token)).toBe(false);
    expect(hasValidToken(req(token), token)).toBe(false);
    expect(hasValidToken(req(`Bearer ${token}`), token)).toBe(true);
    expect(hasValidToken(req(`bearer ${token}`), token)).toBe(true);
  });
});

describe("origin and host check", () => {
  const allowed = allowedFor(4747, "http://127.0.0.1:5174");
  const req = (headers: Record<string, string>) =>
    new Request("http://127.0.0.1:4747/api/state", { headers });

  test("lets the app, the dev UI and header-less clients through", () => {
    expect(checkOrigin(req({ host: "127.0.0.1:4747" }), allowed)).toBeNull();
    expect(
      checkOrigin(req({ host: "localhost:4747", origin: "http://localhost:4747" }), allowed),
    ).toBeNull();
    expect(
      checkOrigin(req({ host: "127.0.0.1:5174", origin: "http://127.0.0.1:5174" }), allowed),
    ).toBeNull();
  });

  test("refuses other web pages and other host names", () => {
    expect(
      checkOrigin(req({ host: "127.0.0.1:4747", origin: "https://evil.example" }), allowed),
    ).toBe("Origin not allowed");
    expect(checkOrigin(req({ host: "127.0.0.1:4747", origin: "null" }), allowed)).toBe(
      "Origin not allowed",
    );
    expect(checkOrigin(req({ host: "evil.example:4747" }), allowed)).toBe("Unknown host");
  });
});
