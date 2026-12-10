import { expect, test } from "bun:test";

// Fixed folders, so importing the config creates none.
process.env.VATAHA_E2E_DATA_DIR = "/nonexistent/vataha-e2e";
process.env.VATAHA_E2E_CORE_DATA_DIR = "/nonexistent/vataha-e2e-core";
process.env.VATAHA_E2E_PORT = "4900";
delete process.env.VATAHA_E2E_CORE_PORT;

test("real-core specs have their own core and never wait on another project", async () => {
  const { default: config } = await import("../../playwright.config");
  const projects = config.projects ?? [];
  const core = projects.find((project) => project.name === "core");
  const injected = projects.find((project) => project.name === "chromium");

  for (const project of projects) expect(project.dependencies ?? []).toEqual([]);
  expect(core?.use?.baseURL).toBe("http://127.0.0.1:4901");
  expect(injected?.use?.baseURL).toBe("http://127.0.0.1:4900");
  expect(core?.metadata).toEqual({ dataDir: "/nonexistent/vataha-e2e-core" });
  expect(injected?.metadata).toEqual({ dataDir: "/nonexistent/vataha-e2e" });

  const servers = [config.webServer ?? []].flat();
  expect(servers.map((server) => [server.url, server.env?.VATAHA_DATA_DIR])).toEqual([
    ["http://127.0.0.1:4900/api/health", "/nonexistent/vataha-e2e"],
    ["http://127.0.0.1:4901/api/health", "/nonexistent/vataha-e2e-core"],
  ]);
});
