import { expect, test } from "bun:test";

// A fixed folder, so importing the config creates none.
process.env.VATAHA_E2E_DATA_DIR = "/nonexistent/vataha-e2e";
process.env.VATAHA_E2E_PORT = "4900";

test("each real-core group has its own core and never waits on another project", async () => {
  const { default: config } = await import("../../playwright.config");
  const projects = config.projects ?? [];
  for (const project of projects) expect(project.dependencies ?? []).toEqual([]);
  expect(
    projects.map((project) => [project.name, project.use?.baseURL, project.metadata?.dataDir]),
  ).toEqual([
    ["chromium", "http://127.0.0.1:4900", "/nonexistent/vataha-e2e/chromium"],
    ["core-board", "http://127.0.0.1:5000", "/nonexistent/vataha-e2e/board"],
    ["core-task", "http://127.0.0.1:5100", "/nonexistent/vataha-e2e/task"],
    ["core-rooms", "http://127.0.0.1:5200", "/nonexistent/vataha-e2e/rooms"],
    ["core-agents", "http://127.0.0.1:5300", "/nonexistent/vataha-e2e/agents"],
    ["core-settings", "http://127.0.0.1:5400", "/nonexistent/vataha-e2e/settings"],
  ]);
  // The injected-state specs leave out every real-core test; each group takes only its own.
  const injected = projects[0];
  expect(String(injected?.grepInvert)).toBe("/@core/");
  expect(projects.filter((project) => String(project.grep) === "/@core/").length).toBe(3);

  const servers = [config.webServer ?? []].flat();
  expect(servers.map((server) => [server.url, server.env?.VATAHA_DATA_DIR])).toEqual(
    projects.map((project) => [`${project.use?.baseURL}/api/health`, project.metadata?.dataDir]),
  );
});
