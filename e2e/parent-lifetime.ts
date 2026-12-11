// Preloaded only in e2e servers. The shell launched by Playwright is not the owner:
// its runner is, so an orphaned shell must not keep the core or fake GitHub alive.
import { exitWithParent } from "../src/core/platform/process";

const runnerPid = Number(process.env.VATAHA_E2E_PARENT_PID);
if (!Number.isSafeInteger(runnerPid) || runnerPid <= 1) {
  throw new Error("An e2e server requires its runner's process id.");
}
exitWithParent(runnerPid);
