import { expect, test } from "bun:test";
import { join } from "node:path";

// A fixed folder, so importing the config creates none. The data folders are real paths
// (the cores' VATAHA_DATA_DIR), built with node:path, so Windows gets backslashes.
const root = "/nonexistent/vataha-e2e";
process.env.VATAHA_E2E_DATA_DIR = root;
process.env.VATAHA_E2E_PORT = "4900";

test("each real-core group has its own core and never waits on another project", async () => {
  const { default: config } = await import("../../playwright.config");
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
    ["core-advisor", "http://127.0.0.1:5500", join(root, "advisor")],
    ["core-git", "http://127.0.0.1:5600", join(root, "git")],
    ["core-home", "http://127.0.0.1:5700", join(root, "home")],
    ["core-home-no-engine", "http://127.0.0.1:5800", join(root, "home-no-engine")],
  ]);
  // The injected-state specs leave out every real-core test; each group takes only its own.
  const injected = projects[0];
  expect(String(injected?.grepInvert)).toBe("/@core/");
  expect(projects.filter((project) => String(project.grep) === "/@core/").length).toBe(3);

  const servers = [config.webServer ?? []].flat();
  const cores = servers.filter((server) => server.url?.endsWith("/api/health"));
  expect(cores.map((server) => [server.url, server.env?.VATAHA_DATA_DIR])).toEqual(
    projects.map((project) => [`${project.use?.baseURL}/api/health`, project.metadata?.dataDir]),
  );
  // Only the git group's core reaches the fake GitHub, on the port after the last group's.
  const github = "http://127.0.0.1:5900";
  expect(servers.find((server) => !cores.includes(server))?.url).toBe(`${github}/__control/health`);
  expect(cores.map((server) => server.env?.VATAHA_GITHUB_API_URL ?? null)).toEqual([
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
