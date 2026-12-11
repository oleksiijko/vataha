import { expect, test } from "bun:test";
import type { Engine } from "./contracts";
import { setupEngineAvailability } from "./setup-engine";

test("setup requires installation, ACP and toolsOff together", () => {
  const engine: Pick<Engine, "driver" | "toolsOff" | "status"> = {
    driver: "acp",
    toolsOff: {},
    status: {
      installed: true,
      version: null,
      problem: null,
      loggedIn: null,
      notice: null,
      checkedAt: 1,
    },
  };
  expect(setupEngineAvailability(engine)).toBe("ready");
  expect(setupEngineAvailability({ ...engine, toolsOff: undefined })).toBe("unsupported");
  expect(setupEngineAvailability({ ...engine, driver: "exec" })).toBe("unsupported");
  expect(setupEngineAvailability({ ...engine, status: null })).toBe("not-installed");
  if (!engine.status) throw new Error("Expected installed fixture");
  expect(
    setupEngineAvailability({ ...engine, status: { ...engine.status, installed: false } }),
  ).toBe("not-installed");
});
