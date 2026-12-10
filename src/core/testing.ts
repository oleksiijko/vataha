// Helpers for tests: a throwaway data folder, and a real core on a free port.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Core, type CoreConfig, type CoreServices, startCore } from "./main";

/** A new empty folder under the system temp folder. Never ~/.vataha. */
export function makeTempDir(prefix = "vataha-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface TestCore extends Core {
  /** Fetches a core path with the bearer token. */
  api(path: string, init?: RequestInit): Promise<Response>;
  /** Stops the core and deletes its data folder. */
  dispose(): Promise<void>;
}

/** Starts a core on a free port with a fresh data folder and no UI; `services` swaps in fakes. */
export async function startTestCore(
  overrides: Partial<CoreConfig> = {},
  services: CoreServices = {},
): Promise<TestCore> {
  const dataDir = overrides.dataDir ?? makeTempDir();
  const core = await startCore(
    { port: 0, uiDir: null, devUiOrigin: null, ...overrides, dataDir },
    services,
  );
  return {
    ...core,
    api(path, init = {}) {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${core.token}`);
      return fetch(`${core.url}${path}`, { ...init, headers });
    },
    async dispose() {
      await core.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
