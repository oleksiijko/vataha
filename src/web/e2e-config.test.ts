import { expect, test } from "bun:test";
import { join } from "node:path";

// A fixed folder, so importing the config creates none. The data folders are real paths
// (the cores' VATAHA_DATA_DIR), built with node:path, so Windows gets backslashes.
const root = "/nonexistent/vataha-e2e";

test("each real-core group has its own core and never waits on another project", async () => {
  const previous = { root: process.env.VATAHA_E2E_DATA_DIR, port: process.env.VATAHA_E2E_PORT };
  process.env.VATAHA_E2E_DATA_DIR = root;
  process.env.VATAHA_E2E_PORT = "4831";
  const { default: config } = await import("../../playwright.config").finally(() => {
    if (previous.root === undefined) delete process.env.VATAHA_E2E_DATA_DIR;
    else process.env.VATAHA_E2E_DATA_DIR = previous.root;
    if (previous.port === undefined) delete process.env.VATAHA_E2E_PORT;
    else process.env.VATAHA_E2E_PORT = previous.port;
  });
  expect(config.retries).toBe(0);
  const projects = config.projects ?? [];
  for (const project of projects) expect(project.dependencies ?? []).toEqual([]);
  expect(
    projects.map((project) => [project.name, project.use?.baseURL, project.metadata?.dataDir]),
  ).toEqual([
    ["chromium", "http://127.0.0.1:4831", join(root, "chromium")],
    ["core-board", "http://127.0.0.1:4931", join(root, "core-board")],
    ["core-task", "http://127.0.0.1:5031", join(root, "core-task")],
    ["core-rooms", "http://127.0.0.1:5131", join(root, "core-rooms")],
    ["core-agents", "http://127.0.0.1:5231", join(root, "core-agents")],
    ["core-settings", "http://127.0.0.1:5331", join(root, "core-settings")],
    ["core-hosting", "http://127.0.0.1:5431", join(root, "core-hosting")],
    ["core-extensions", "http://127.0.0.1:5531", join(root, "core-extensions")],
    ["core-flows", "http://127.0.0.1:5631", join(root, "core-flows")],
    ["core-advisor", "http://127.0.0.1:5731", join(root, "core-advisor")],
    ["core-git", "http://127.0.0.1:5831", join(root, "core-git")],
    ["core-assembly", "http://127.0.0.1:5931", join(root, "core-assembly")],
    ["core-home", "http://127.0.0.1:6031", join(root, "core-home")],
    ["core-home-no-engine", "http://127.0.0.1:6131", join(root, "core-home-no-engine")],
    ["core-floor", "http://127.0.0.1:6231", join(root, "core-floor")],
    ["core-history", "http://127.0.0.1:6331", join(root, "core-history")],
    ["core-crew", "http://127.0.0.1:6431", join(root, "core-crew")],
    ["firefox", "http://127.0.0.1:6531", join(root, "firefox")],
    ["firefox-board", "http://127.0.0.1:6631", join(root, "firefox-board")],
    ["firefox-task", "http://127.0.0.1:6731", join(root, "firefox-task")],
    ["firefox-settings", "http://127.0.0.1:6831", join(root, "firefox-settings")],
    ["firefox-hosting", "http://127.0.0.1:6931", join(root, "firefox-hosting")],
    ["firefox-extensions", "http://127.0.0.1:7031", join(root, "firefox-extensions")],
    ["webkit", "http://127.0.0.1:7131", join(root, "webkit")],
    ["webkit-board", "http://127.0.0.1:7231", join(root, "webkit-board")],
    ["webkit-task", "http://127.0.0.1:7331", join(root, "webkit-task")],
    ["webkit-settings", "http://127.0.0.1:7431", join(root, "webkit-settings")],
    ["webkit-hosting", "http://127.0.0.1:7531", join(root, "webkit-hosting")],
    ["webkit-extensions", "http://127.0.0.1:7631", join(root, "webkit-extensions")],
  ]);
  // The injected-state specs leave out every real-core test; each group takes only its own.
  const injected = projects.filter((project) =>
    ["chromium", "firefox", "webkit"].includes(project.name ?? ""),
  );
  expect(injected).toHaveLength(3);
  for (const project of injected) {
    expect(String(project.grepInvert)).toBe("/@core/");
    expect(project.testIgnore).toEqual(injected[0]?.testIgnore);
  }
  expect(projects.filter((project) => String(project.grep) === "/@core/")).toHaveLength(5);
  for (const browser of ["firefox", "webkit"] as const) {
    const browserProjects = projects.filter((project) => project.name?.startsWith(browser));
    expect(browserProjects).toHaveLength(6);
    for (const project of browserProjects) expect(project.use?.browserName).toBe(browser);
    for (const group of ["board", "task", "settings", "hosting", "extensions"]) {
      const original = projects.find((project) => project.name === `core-${group}`);
      const project = projects.find((project) => project.name === `${browser}-${group}`);
      expect(project?.testMatch).toEqual(original?.testMatch);
      expect(project?.grep).toEqual(original?.grep);
      expect(project?.workers).toBe(1);
    }
  }

  const servers = [config.webServer ?? []].flat();
  expect(
    servers.every((server) => server.command.includes("--preload ./e2e/parent-lifetime.ts")),
  ).toBe(true);
  const cores = servers.filter((server) => server.url?.endsWith("/api/health"));
  expect(cores.map((server) => [server.url, server.env?.VATAHA_DATA_DIR])).toEqual(
    projects.map((project) => [`${project.use?.baseURL}/api/health`, project.metadata?.dataDir]),
  );
  // Every core stays off the user's GitHub CLI; only the git specs exercise the fake API.
  const github = "http://127.0.0.1:7731";
  expect(servers.find((server) => !cores.includes(server))?.url).toBe(`${github}/__control/health`);
  expect(cores.map((server) => server.env?.VATAHA_GITHUB_API_URL ?? null)).toEqual(
    cores.map(() => github),
  );
  expect(projects.find((project) => project.name === "core-git")?.metadata?.githubUrl).toBe(github);
  const homeServers = cores.filter((server) => server.command.includes("e2e/home-server.ts"));
  expect(homeServers).toHaveLength(2);
  expect(homeServers.map((server) => server.env?.VATAHA_HOME_NO_ENGINE ?? null)).toEqual([
    null,
    "1",
  ]);
  expect(cores.every((server) => server.env?.VATAHA_FAKE_ENGINE === "1")).toBe(true);
});

test("e2e group ports stay unique and skip browser-refused ports", () => {
  for (const base of [4831, 4841, 6567]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        'import config from "./playwright.config"; console.log(JSON.stringify([config.webServer].flat().map(s => new URL(s.url).port)))',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, VATAHA_E2E_PORT: String(base) },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(result.exitCode).toBe(0);
    const ports = JSON.parse(result.stdout.toString()) as string[];
    expect(ports).not.toContain("5060");
    expect(ports).not.toContain("5061");
    expect(ports).not.toContain("6667");
    expect(ports).toHaveLength(30);
    expect(ports.every((port) => ![0, 60, 61].includes(Number(port) % 100))).toBe(true);
    expect(new Set(ports).size).toBe(ports.length);
    expect(ports[0]).toBe(String(base));
  }
});

test("e2e refuses prohibited suffixes and an exhausted port range before starting servers", () => {
  for (const base of [4900, 4860, 4861, 65531]) {
    const result = Bun.spawnSync([process.execPath, "-e", 'import "./playwright.config"'], {
      cwd: process.cwd(),
      env: { ...process.env, VATAHA_E2E_PORT: String(base) },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("VATAHA_E2E_PORT");
  }
});
