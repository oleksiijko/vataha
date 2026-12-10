import { rmSync } from "node:fs";

/** Removes the run's data folder; every core kept its data in a subfolder of it. */
export default function teardown(): void {
  const dir = process.env.VATAHA_E2E_DATA_DIR;
  if (dir) rmSync(dir, { recursive: true, force: true });
}
