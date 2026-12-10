import { rmSync } from "node:fs";

export default function teardown(): void {
  for (const dir of [process.env.VATAHA_E2E_DATA_DIR, process.env.VATAHA_E2E_CORE_DATA_DIR]) {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
