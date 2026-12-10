import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// A throwaway data folder, shared by the server below and the specs (workers inherit env).
process.env.VATAHA_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "vataha-e2e-"));
const port = Number(process.env.VATAHA_E2E_PORT ?? 4791);

export default defineConfig({
  testDir: "e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  globalTeardown: "./e2e/teardown.ts",
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Serves the built UI; `bun run e2e` builds it first.
    command: "bun src/cli/index.ts --no-open",
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    // The fake engine lets specs run real tasks without any agent CLI installed.
    env: {
      VATAHA_PORT: String(port),
      VATAHA_DATA_DIR: process.env.VATAHA_E2E_DATA_DIR,
      VATAHA_FAKE_ENGINE: "1",
    },
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    stdout: "pipe",
  },
});
