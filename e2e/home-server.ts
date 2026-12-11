import { join } from "node:path";
import { fakeEngine } from "../src/core/engines/registry";
import { configFromEnv, startCore } from "../src/core/main";
import { onStopSignal } from "../src/core/platform/process";

try {
  if (
    !process.env.VATAHA_E2E_DATA_DIR ||
    !process.env.VATAHA_DATA_DIR ||
    process.env.VATAHA_FAKE_ENGINE !== "1"
  ) {
    throw new Error("Home fixtures need a throwaway data folder and fake engines.");
  }
  const fake = fakeEngine();
  fake.definition.launch.env = {
    ...fake.definition.launch.env,
    VATAHA_FAKE_HOME_GATE: join(process.env.VATAHA_DATA_DIR, "setup-stream-gate"),
  };
  const core = await startCore(configFromEnv(), {
    engines: process.env.VATAHA_HOME_NO_ENGINE === "1" ? [] : [fake],
  });
  let stopping = false;
  onStopSignal(() => {
    if (stopping) return;
    stopping = true;
    core.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error("Could not stop the Home fixture", error);
        process.exit(1);
      },
    );
  });
} catch (error) {
  console.error("Could not start the Home fixture", error);
  process.exit(1);
}
