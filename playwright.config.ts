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
if (!Number.isInteger(port) || port < 1024 || [0, 60, 61].includes(port % 100)) {
  throw new Error("VATAHA_E2E_PORT must be an unprivileged port not ending in 00, 60 or 61.");
}
const BROWSERS = ["chromium", "firefox", "webkit"] as const;
const DESKTOP_DEVICE = {
  chromium: "Desktop Chrome",
  firefox: "Desktop Firefox",
  webkit: "Desktop Safari",
};
const CROSS_BROWSER_GROUPS = new Set(["board", "task", "settings", "extensions", "hosting"]);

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
  { name: "task", file: /(?:task|composer|release)\.core\.spec\.ts$/, workers: 1 },
  { name: "rooms", file: /rooms\.spec\.ts$/, tagged: true },
  { name: "agents", file: /agents\.spec\.ts$/, tagged: true },
  // Its tests share the fake engine's driver setting and restore it, one at a time.
  { name: "settings", file: /(?:settings|accounts)\.spec\.ts$/, tagged: true, workers: 1 },
  {
    name: "hosting",
    file: /hosting\.core\.spec\.ts$/,
    workers: 1,
    command: "bun --no-env-file --preload ./e2e/parent-lifetime.ts e2e/hosting-server.ts",
  },
  { name: "extensions", file: /extensions\.core\.spec\.ts$/, workers: 1 },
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

// Keep each browser and real-core group on its own server, with the existing
// Chromium names intact so focused commands keep working.
const suites = BROWSERS.flatMap((browser) => [
  { name: browser, browser, group: undefined },
  ...CORE_GROUPS.filter(
    (group) => browser === "chromium" || CROSS_BROWSER_GROUPS.has(group.name),
  ).map((group) => ({
    name: browser === "chromium" ? `core-${group.name}` : `${browser}-${group.name}`,
    browser,
    group,
  })),
]);

// Preserve 100-port spacing while reserving ports browsers refuse.
const refusedPorts = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);
const ports: number[] = [];
let next = port;
for (let n = 0; n <= suites.length; n++) {
  while (refusedPorts.has(next)) next += 100;
  if (next > 65535) throw new Error("VATAHA_E2E_PORT leaves too few ports for the e2e servers.");
  ports.push(next);
  next += 100;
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
const served = (
  serverPort: number,
  dataDir: string,
  browser: (typeof BROWSERS)[number],
  githubUrl?: string,
): Project => ({
  metadata: { dataDir, ...(githubUrl && { githubUrl }) },
  use: {
    ...devices[DESKTOP_DEVICE[browser]],
    browserName: browser,
    baseURL: `http://127.0.0.1:${serverPort}`,
  },
});

const groups = suites.map((suite, n) => ({
  ...suite,
  port: ports[n] ?? port,
  dataDir: join(root, suite.name),
}));

export default defineConfig({
  testDir: "e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  use: { trace: "retain-on-failure" },
  projects: groups.map(
    ({ name, browser, group, port, dataDir }): Project => ({
      name,
      ...(group
        ? {
            testMatch: group.file,
            ...(group.tagged && { grep: /@core/ }),
            ...(group.workers && { workers: group.workers }),
          }
        : {
            // Same injected-state specs in every browser; real-core tests run separately.
            testIgnore: CORE_GROUPS.filter((group) => !group.tagged).map((group) => group.file),
            grepInvert: /@core/,
          }),
      ...served(port, dataDir, browser, group?.github ? githubUrl : undefined),
    }),
  ),
  webServer: [
    ...groups.map(({ group, port, dataDir }) =>
      server(port, dataDir, group?.command, {
        ...(group?.name === "home-no-engine" ? { VATAHA_HOME_NO_ENGINE: "1" } : {}),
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
