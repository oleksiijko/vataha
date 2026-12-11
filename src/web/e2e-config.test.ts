import { expect, test } from "bun:test";
import { join } from "node:path";

// A fixed folder, so importing the config creates none. The data folders are real paths
// (the cores' VATAHA_DATA_DIR), built with node:path, so Windows gets backslashes.
const root = "/nonexistent/vataha-e2e";

test("each real-core group has its own core and never waits on another project", async () => {
  const previous = { root: process.env.VATAHA_E2E_DATA_DIR, port: process.env.VATAHA_E2E_PORT };
  process.env.VATAHA_E2E_DATA_DIR = root;
  process.env.VATAHA_E2E_PORT = "4900";
  const { default: config } = await import("../../playwright.config").finally(() => {
    if (previous.root === undefined) delete process.env.VATAHA_E2E_DATA_DIR;
    else process.env.VATAHA_E2E_DATA_DIR = previous.root;
    if (previous.port === undefined) delete process.env.VATAHA_E2E_PORT;
    else process.env.VATAHA_E2E_PORT = previous.port;
  });
  const projects = config.projects ?? [];
  for (const project of projects) expect(project.dependencies ?? []).toEqual([]);
  expect(
    projects.map((project) => [project.name, project.use?.baseURL, project.metadata?.dataDir]),
  ).toEqual([
    ["chromium", "http://127.0.0.1:4900", join(root, "chromium")],
    ["core-board", "http://127.0.0.1:5000", join(root, "board")],
    ["core-task", "http://127.0.0.1:5100", join(root, "task")],
    ["core-rooms", "http://127.0.0.1:5200", join(root, "rooms")],
    ["core-agents", "http://127.0.0.1:5300", join(root, "agents")],
    ["core-settings", "http://127.0.0.1:5400", join(root, "settings")],
    ["core-flows", "http://127.0.0.1:5500", join(root, "flows")],
    ["core-advisor", "http://127.0.0.1:5600", join(root, "advisor")],
    ["core-git", "http://127.0.0.1:5700", join(root, "git")],
    ["core-home", "http://127.0.0.1:5800", join(root, "home")],
    ["core-home-no-engine", "http://127.0.0.1:5900", join(root, "home-no-engine")],
    ["core-floor", "http://127.0.0.1:6000", join(root, "floor")],
    ["core-history", "http://127.0.0.1:6100", join(root, "history")],
    ["core-crew", "http://127.0.0.1:6200", join(root, "crew")],
  ]);
  // The injected-state specs leave out every real-core test; each group takes only its own.
  const injected = projects[0];
  expect(String(injected?.grepInvert)).toBe("/@core/");
  expect(projects.filter((project) => String(project.grep) === "/@core/").length).toBe(3);

  const servers = [config.webServer ?? []].flat();
  expect(
    servers.every((server) => server.command.includes("--preload ./e2e/parent-lifetime.ts")),
  ).toBe(true);
  const cores = servers.filter((server) => server.url?.endsWith("/api/health"));
  expect(cores.map((server) => [server.url, server.env?.VATAHA_DATA_DIR])).toEqual(
    projects.map((project) => [`${project.use?.baseURL}/api/health`, project.metadata?.dataDir]),
  );
  // Only the git group's core reaches the fake GitHub, on the port after the last group's.
  const github = "http://127.0.0.1:6300";
  expect(servers.find((server) => !cores.includes(server))?.url).toBe(`${github}/__control/health`);
  expect(cores.map((server) => server.env?.VATAHA_GITHUB_API_URL ?? null)).toEqual([
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    github,
    null,
    null,
    null,
    null,
    null,
  ]);
  expect(projects.find((project) => project.name === "core-git")?.metadata?.githubUrl).toBe(github);
  const homeServers = cores.filter((server) => server.command.includes("e2e/home-server.ts"));
  expect(homeServers).toHaveLength(2);
  expect(homeServers.map((server) => server.env?.VATAHA_HOME_NO_ENGINE ?? null)).toEqual([
    null,
    "1",
  ]);
  expect(cores.every((server) => server.env?.VATAHA_FAKE_ENGINE === "1")).toBe(true);
});

test("the flows worktree never assigns Chromium's refused 5060/5061 ports", () => {
  for (const base of [4860, 4861]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        'import config from "./playwright.config"; console.log(JSON.stringify([config.webServer].flat().map(s => new URL(s.url).port)))',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, VATAHA_E2E_DATA_DIR: root, VATAHA_E2E_PORT: String(base) },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(result.exitCode).toBe(0);
    const ports: string[] = JSON.parse(result.stdout.toString());
    expect(ports).not.toContain("5060");
    expect(ports).not.toContain("5061");
    expect(new Set(ports).size).toBe(15);
    expect(ports[0]).toBe(String(base));
  }
});
