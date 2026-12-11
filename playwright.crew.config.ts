import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

if (!process.env.VATAHA_E2E_DATA_DIR) {
  const made = mkdtempSync(join(tmpdir(), "vataha-crew-e2e-"));
  process.env.VATAHA_E2E_DATA_DIR = made;
  process.on("exit", () => rmSync(made, { recursive: true, force: true }));
}
const dataDir = join(process.env.VATAHA_E2E_DATA_DIR, "core");
const port = Number(process.env.VATAHA_E2E_PORT ?? 4911);
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: "e2e",
  testMatch: [
    "agents.spec.ts",
    "board.spec.ts",
    "board.core.spec.ts",
    "crew-setup.spec.ts",
    "flows.core.spec.ts",
    "task.core.spec.ts",
  ],
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL, trace: "retain-on-failure", actionTimeout: 10_000 },
  projects: [{ name: "crew", metadata: { dataDir } }],
  webServer: {
    command: "bun --no-env-file e2e/crew-server.ts",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    env: { VATAHA_PORT: String(port), VATAHA_DATA_DIR: dataDir, VATAHA_FAKE_ENGINE: "1" },
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    stdout: "ignore",
  },
});
