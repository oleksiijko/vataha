import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Locator, type Page, test } from "@playwright/test";
import type { State } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";

/** Fixture git uses argv, a test identity and unsigned commits. */
export function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=e2e",
      "-c",
      "user.email=e2e@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: dir, encoding: "utf8" },
  ).trim();
}

/** The token of the core serving the running test's project (each has its own). */
export function token(): string {
  const dir: unknown = test.info().project.metadata.dataDir;
  if (typeof dir !== "string") throw new Error("no data folder; run through playwright.config.ts");
  return readFileSync(join(dir, "token"), "utf8").trim();
}

/**
 * A new folder inside the run's data folder, so it is removed with it once the cores, which
 * may still use it (a project, its worktrees), have stopped.
 */
export function tempDir(prefix: string): string {
  const root = process.env.VATAHA_E2E_DATA_DIR;
  if (!root) throw new Error("no data folder; run through playwright.config.ts");
  return mkdtempSync(join(root, prefix));
}

export const SAMPLE = sampleState(Date.now());

type OpenOptions = {
  /** Serve the sample crew instead of the empty core (default true). */
  sample?: boolean;
  /** Serve this state instead of the sample crew. */
  state?: State;
  /** Stored theme choice, written before any page script runs. */
  theme?: "auto" | "dark" | "light";
};

/** Opens `path` signed in. Live frames still come from the real core. */
export async function openApp(page: Page, path = "/", options: OpenOptions = {}): Promise<void> {
  const cpuRate = Number(process.env.VATAHA_E2E_CPU_RATE ?? 1);
  if (cpuRate !== 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  }
  const { sample = true, state, theme } = options;
  if (theme) {
    await page.addInitScript((value) => {
      if (!sessionStorage.getItem("e2e.theme-set")) {
        localStorage.setItem("vataha.theme", value);
        sessionStorage.setItem("e2e.theme-set", "1");
      }
    }, theme);
  }
  if (sample || state) {
    const body = JSON.stringify(state ?? SAMPLE);
    await page.route("**/api/state", (route) =>
      route.fulfill({ contentType: "application/json", body }),
    );
  }
  await page.goto(`${path}#token=${token()}`);
  await page.getByRole("navigation", { name: "Main" }).waitFor();
}

export function sampleTask(title: string) {
  const task = SAMPLE.tasks.find((t) => t.title === title);
  if (!task) throw new Error(`no sample task "${title}"`);
  return task;
}

/** Native paste with user activation; Firefox/WebKit cannot grant Chromium's permission pair. */
export async function pasteText(field: Locator, text: string): Promise<void> {
  if (test.info().project.use.browserName === "chromium") {
    await field.page().context().grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await field.click();
  await field.page().evaluate((value) => navigator.clipboard.writeText(value), text);
  await field.press("ControlOrMeta+v");
}

/** macOS WebKit uses Option+Tab to include buttons and links in keyboard navigation. */
export async function pressTab(page: Page, backwards = false): Promise<void> {
  const allControls =
    process.platform === "darwin" && test.info().project.use.browserName === "webkit";
  await page.keyboard.press(`${allControls ? "Alt+" : ""}${backwards ? "Shift+" : ""}Tab`);
}
