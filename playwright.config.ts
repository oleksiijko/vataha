import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Two throwaway cores, each with its own data folder (workers inherit env): one serves the
// specs that inject state, the other the real-core specs (`*.core.spec.ts`), whose live
// frames would otherwise reach pages that show injected state. Neither project depends on
// the other, so a failing injected-state spec never skips a real-core one.
process.env.VATAHA_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "vataha-e2e-"));
process.env.VATAHA_E2E_CORE_DATA_DIR ??= mkdtempSync(join(tmpdir(), "vataha-e2e-core-"));
const port = Number(process.env.VATAHA_E2E_PORT ?? 4791);
// 100 up, not 1: the e2e ports of parallel worktrees sit next to each other (4821, 4822…).
const corePort = Number(process.env.VATAHA_E2E_CORE_PORT ?? port + 100);

const server = (serverPort: number, dataDir: string) => ({
  // Serves the built UI; `bun run e2e` builds it first.
  command: "bun src/cli/index.ts --no-open",
  url: `http://127.0.0.1:${serverPort}/api/health`,
  reuseExistingServer: false,
  env: {
    VATAHA_PORT: String(serverPort),
    VATAHA_DATA_DIR: dataDir,
    // The scripted engine for `*.core.spec.ts`.
    VATAHA_FAKE_ENGINE: "1",
  },
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
  stdout: "pipe" as const,
});

export default defineConfig({
  testDir: "e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  globalTeardown: "./e2e/teardown.ts",
  use: { trace: "retain-on-failure" },
  projects: [
    {
      name: "chromium",
      testIgnore: /\.core\.spec\.ts$/,
      metadata: { dataDir: process.env.VATAHA_E2E_DATA_DIR },
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` },
    },
    {
      name: "core",
      testMatch: /\.core\.spec\.ts$/,
      metadata: { dataDir: process.env.VATAHA_E2E_CORE_DATA_DIR },
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${corePort}` },
    },
  ],
  webServer: [
    server(port, process.env.VATAHA_E2E_DATA_DIR),
    server(corePort, process.env.VATAHA_E2E_CORE_DATA_DIR),
  ],
});
