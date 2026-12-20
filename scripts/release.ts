import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { resolveExecutable, runFor } from "../src/core/platform/process";
import { healthSchema } from "../src/shared/contracts";
import { assetName, packageTargetSchema } from "../src/shared/install";

export function verifyReleaseTag(tag: string | undefined): void {
  if (tag !== `v${pkg.version}`) throw new Error(`Release tag must be v${pkg.version}.`);
}

export function verifyChecksum(name: string, bytes: Uint8Array, checksum: string): void {
  const expected = `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`;
  if (checksum !== expected) throw new Error(`Checksum mismatch for ${name}.`);
}

async function smoke(target: string | undefined): Promise<void> {
  const executable = resolve("dist/release", assetName(packageTargetSchema.parse(target)));
  verifyChecksum(
    basename(executable),
    readFileSync(executable),
    readFileSync(`${executable}.sha256`, "utf8"),
  );
  const command = resolveExecutable(executable);
  if (!command) throw new Error(`Executable not found: ${executable}`);
  const dataDir = mkdtempSync(join(tmpdir(), "vataha-release-smoke-"));
  const port = 48237;
  const env = {
    ...process.env,
    VATAHA_DATA_DIR: dataDir,
    VATAHA_FAKE_ENGINE: "1",
    VATAHA_PORT: String(port),
  };
  const run = async (...args: string[]) => {
    const result = await runFor([command, ...args], env, 30_000);
    if (result?.code !== 0) throw new Error(`Executable smoke check failed: ${args.join(" ")}`);
    return result.out.trim();
  };
  let startAttempted = false;
  let stopped = false;
  try {
    // Refuse a busy runner port before starting an instance; never attach to another app.
    const probe = createServer();
    await new Promise<void>((resolvePort, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () =>
        probe.close((error) => (error ? reject(error) : resolvePort())),
      );
    });
    if ((await run("--version")) !== pkg.version)
      throw new Error("Executable version does not match package.json.");
    startAttempted = true;
    await run("start", "--background", "--no-open");
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Health check returned ${response.status}.`);
    const health = healthSchema.parse(await response.json());
    if (health.version !== pkg.version)
      throw new Error("Health check version does not match package.json.");
  } finally {
    try {
      if (startAttempted) await run("stop");
      stopped = true;
    } finally {
      // Retain the data and lifecycle record if shutdown fails, so the runner log can diagnose it.
      if (stopped) rmSync(dataDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "tag") verifyReleaseTag(process.env.GITHUB_REF_NAME);
    else if (process.argv[2] === "smoke") await smoke(process.argv[3]);
    else throw new Error("Use release.ts tag|smoke <target>.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
