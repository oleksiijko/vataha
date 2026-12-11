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
  const core = await startCore(configFromEnv(), {
    engines: process.env.VATAHA_HOME_NO_ENGINE === "1" ? [] : [fakeEngine()],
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
