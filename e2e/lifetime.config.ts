import { resolve } from "node:path";
import config from "../playwright.config";

export default {
  ...config,
  webServer: [config.webServer ?? []]
    .flat()
    .map((server) => ({ ...server, cwd: resolve(import.meta.dir, "..") })),
  timeout: 0,
  retries: 0,
  testDir: "./fixtures",
  projects: [{ ...config.projects?.[0], name: "lifetime", testMatch: /runner.fixture.ts$/ }],
};
