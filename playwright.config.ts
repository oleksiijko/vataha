import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices, type Project } from "@playwright/test";
import "./src/test-setup";

// One throwaway folder (workers inherit env); every core below keeps its data in its own
// subfolder of it. The process that made it removes it as it exits, once Playwright has
// stopped the cores: a globalTeardown runs before that, while they still use their files.
if (!process.env.VATAHA_E2E_DATA_DIR) {
  const made = mkdtempSync(join(tmpdir(), "vataha-e2e-"));
  process.env.VATAHA_E2E_DATA_DIR = made;
  process.on("exit", () => rmSync(made, { recursive: true, force: true }));
}
const root = process.env.VATAHA_E2E_DATA_DIR;
const port = Number(process.env.VATAHA_E2E_PORT ?? 4791);

/**
 * The real-core groups. Each gets its own core, so one group's live frames never reach
 * another's pages, a failure in one never skips another, and groups run side by side. A
 * group is a file, and within a mixed file the tests tagged `@core`. The order fixes the
 * ports advance from `VATAHA_E2E_PORT` in steps of 100, skipping refused ports (the e2e ports
 * of parallel worktrees sit next to each other, 4821, 4822…).
 */
const CORE_GROUPS: {
  name: string;
  file: RegExp;
  tagged?: true;
  workers?: number;
  command?: string;
  /** Its core reaches the fake GitHub below instead of GitHub. */
  github?: true;
}[] = [
  // Serial files on one core: run again, a file waits for its previous run to finish.
  { name: "board", file: /board\.core\.spec\.ts$/, workers: 1 },
  { name: "task", file: /(?:task|composer)\.core\.spec\.ts$/, workers: 1 },
  { name: "rooms", file: /rooms\.spec\.ts$/, tagged: true },
  { name: "agents", file: /agents\.spec\.ts$/, tagged: true },
  // Its tests share the fake engine's driver setting and restore it, one at a time.
  { name: "settings", file: /(?:settings|accounts)\.spec\.ts$/, tagged: true, workers: 1 },
  { name: "flows", file: /flows\.(core|review)\.spec\.ts$/, workers: 1 },
  {
    name: "advisor",
    file: /advisor\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/advisor-server.ts",
  },
  // One fake GitHub for the file: its pull requests are numbered in order.
  { name: "git", file: /git\.core\.spec\.ts$/, workers: 1, github: true },
  { name: "assembly", file: /assembly\.core\.spec\.ts$/, workers: 1 },
  {
    name: "home",
    file: /home\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/home-server.ts",
  },
  {
    name: "home-no-engine",
    file: /home-no-engine\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/home-server.ts",
  },
  {
    name: "floor",
    file: /floor\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/floor-server.ts",
  },
  {
    name: "history",
    file: /history\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/history-server.ts",
  },
  {
    name: "crew",
    file: /crew-setup\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/crew-server.ts",
  },
];

// A worktree starting on 4860/4861 reaches the SIP ports Chromium refuses. Keep
// the 100-port spacing, reserving the refused slot instead of bypassing browser checks.
const ports = [port];
for (let n = 0; n <= CORE_GROUPS.length; n++) {
  let next = (ports.at(-1) ?? port) + 100;
  while (next === 5060 || next === 5061) next += 100;
  ports.push(next);
}
/** The fake GitHub (e2e/fake-github-server.ts), on the port after the last group's. */
const githubUrl = `http://127.0.0.1:${ports.at(-1)}`;

/** A core serving the built UI (`bun run e2e` builds it first), with the test engines. */
const server = (
  serverPort: number,
  dataDir: string,
  command = "bun --no-env-file --preload ./e2e/parent-lifetime.ts src/cli/index.ts --no-open",
  env: Record<string, string> = {},
) => ({
  command,
  url: `http://127.0.0.1:${serverPort}/api/health`,
  reuseExistingServer: false,
  env: {
    VATAHA_E2E_PARENT_PID: String(process.pid),
    VATAHA_PORT: String(serverPort),
    VATAHA_DATA_DIR: dataDir,
    // Only scripted engines are registered; saved real commands cannot be launched.
    VATAHA_FAKE_ENGINE: "1",
    // Every core stays off the user's GitHub CLI and credentials, including Settings tests.
    VATAHA_GITHUB_API_URL: githubUrl,
    HOME: dataDir,
    USERPROFILE: dataDir,
    XDG_CONFIG_HOME: join(dataDir, ".config"),
    CLAUDE_CONFIG_DIR: join(dataDir, ".claude"),
    CODEX_HOME: join(dataDir, ".codex"),
    GEMINI_CLI_HOME: dataDir,
    ...env,
  },
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
  // The CLI's start-up output contains its temporary sign-in URL.
  stdout: "ignore" as const,
});

/**
 * A project's core: its port, its data folder (`metadata.dataDir`, read by `token()`) and,
 * for a group that has one, the fake GitHub's address (`metadata.githubUrl`).
 */
const served = (serverPort: number, dataDir: string, githubUrl?: string): Project => ({
  metadata: { dataDir, ...(githubUrl && { githubUrl }) },
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${serverPort}` },
});

const groups = CORE_GROUPS.map((group, n) => ({
  ...group,
  port: ports[n + 1] ?? port,
  dataDir: join(root, group.name),
}));

export default defineConfig({
  testDir: "e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { trace: "retain-on-failure" },
  projects: [
    // Specs that inject state; the core behind them only signs pages in and sends frames.
    {
      name: "chromium",
      testIgnore: groups.filter((group) => !group.tagged).map((group) => group.file),
      grepInvert: /@core/,
      ...served(port, join(root, "chromium")),
    },
    ...groups.map(
      (group): Project => ({
        name: `core-${group.name}`,
        testMatch: group.file,
        ...(group.tagged && { grep: /@core/ }),
        ...(group.workers && { workers: group.workers }),
        ...served(group.port, group.dataDir, group.github && githubUrl),
      }),
    ),
  ],
  webServer: [
    server(port, join(root, "chromium")),
    ...groups.map((group) =>
      server(group.port, group.dataDir, group.command, {
        ...(group.github ? { VATAHA_GITHUB_API_URL: githubUrl } : {}),
        ...(group.name === "home-no-engine" ? { VATAHA_HOME_NO_ENGINE: "1" } : {}),
      }),
    ),
    {
      command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/fake-github-server.ts",
      url: `${githubUrl}/__control/health`,
      reuseExistingServer: false,
      env: {
        FAKE_GITHUB_PORT: new URL(githubUrl).port,
        VATAHA_E2E_PARENT_PID: String(process.pid),
      },
      gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
      stdout: "pipe" as const,
    },
  ],
});
