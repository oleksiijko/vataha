import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import config from "../../playwright.config";
import { itemsPageSchema } from "../../src/shared/contracts";
import { core } from "../crew";

test("keep a core and fake engine running until the runner is killed", async ({ request }) => {
  const api = core(request);
  const agent = await api.agent("Lifetime probe");
  const task = await api.task(agent, "Keep running", "echo-pid\ndelay: 60000");
  await api.call("POST", `/api/tasks/${task.id}/start`);
  let enginePid = 0;
  await expect
    .poll(async () => {
      const page = itemsPageSchema.parse(await api.call("GET", `/api/tasks/${task.id}/items`));
      const reply = page.items.find((item) => item.kind === "agent_message");
      enginePid = reply?.kind === "agent_message" ? Number(reply.text) : 0;
      return Number.isSafeInteger(enginePid) && enginePid > 1;
    })
    .toBe(true);
  const root = process.env.VATAHA_E2E_DATA_DIR;
  if (!root) throw new Error("Missing probe data folder");
  const ports = [config.webServer ?? []].flat().map((server) => {
    if (!server.url) throw new Error("Missing server URL");
    return Number(new URL(server.url).port);
  });
  writeFileSync(join(root, "ready.json"), JSON.stringify({ enginePid, ports }));
  await new Promise(() => {});
});
