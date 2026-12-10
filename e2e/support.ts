import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { State } from "../src/shared/contracts";
import { sampleState } from "../src/web/app/preview/sample-data";

export function token(): string {
  const dir = process.env.VATAHA_E2E_DATA_DIR;
  if (!dir) throw new Error("VATAHA_E2E_DATA_DIR is not set; run through playwright.config.ts");
  return readFileSync(join(dir, "token"), "utf8").trim();
}

export const SAMPLE = sampleState(Date.now());

type OpenOptions = {
  /** Serve the sample crew instead of the empty core (default true). */
  sample?: boolean;
  /** Serve this state instead of the sample (implies `sample`). */
  state?: State;
  /** Stored theme choice, written before any page script runs. */
  theme?: "auto" | "dark" | "light";
};

/** Opens `path` signed in. Live frames still come from the real core. */
export async function openApp(page: Page, path = "/", options: OpenOptions = {}): Promise<void> {
  const { sample = true, theme, state } = options;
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
