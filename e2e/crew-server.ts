// A core that cannot discover, inspect or launch a real engine.
import { fakeEngine, fakeExecEngine, fakeTwoDriverEngine } from "../src/core/engines/registry";
import { configFromEnv, serveUntilSignal } from "../src/core/main";

try {
  await serveUntilSignal(configFromEnv(), {
    engines: [
      fakeEngine(),
      fakeTwoDriverEngine(),
      fakeExecEngine("codex"),
      fakeExecEngine("gemini"),
      fakeExecEngine("cursor"),
      fakeExecEngine("antigravity"),
    ],
  });
} catch (error) {
  console.error("The crew test core could not start:", error);
  process.exitCode = 1;
}
