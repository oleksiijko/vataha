import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeEngine, fakeExecEngine } from "../engines/registry";
import { startCore } from "../main";
import { onStopSignal } from "../platform/process";

try {
  const dataDir = process.env.VATAHA_DATA_DIR;
  if (!dataDir) throw new Error("A restart fixture requires its temporary data folder");
  const shutdown = () => {
    // Make the shutdown ordering observable: background work may delay stopAll.
    Bun.sleep(350)
      .then(() => core.stop())
      .then(
        () => process.exit(0),
        (error) => {
          console.error(error);
          process.exit(1);
        },
      );
  };
  const core = await startCore(
    { dataDir, port: 0, uiDir: null, devUiOrigin: null },
    {
      engines: [fakeEngine(), fakeExecEngine("codex")],
      runtime: { instanceId: crypto.randomUUID(), shutdown },
    },
  );
  onStopSignal(shutdown);
  writeFileSync(join(dataDir, "ready.json"), JSON.stringify({ url: core.url }));
} catch (error) {
  console.error(error);
  process.exit(1);
}
