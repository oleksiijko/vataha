import { createHash, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type AdapterProgress, npmManifestSchema } from "@shared/adapter-install";
import type { EngineDefinition } from "@shared/contracts";
import { bunChildArgs } from "../platform/bun-child";
import type { AdapterPackage, AdapterPlan } from "./adapter-lock";

let plans: Record<string, AdapterPlan> = {};
export function configureAdapters(value: Record<string, AdapterPlan>): void {
  plans = value;
}
export function adapterPlan(engineId: string): AdapterPlan | undefined {
  return plans[engineId];
}
export function adapterDirectory(dataDir: string, plan: AdapterPlan): string {
  return join(dataDir, "adapters", `${plan.name}@${plan.version}`);
}

export function verifyIntegrity(bytes: Uint8Array, integrity: string): void {
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
    throw new Error("Invalid SHA-512 integrity.");
  const expected = Buffer.from(integrity.slice(7), "base64");
  if (!timingSafeEqual(createHash("sha512").update(bytes).digest(), expected))
    throw new Error("Adapter download failed its SHA-512 integrity check. Retry the download.");
}

/** A completion marker is published in the same rename as the complete dependency tree. */
export function adapterReady(dataDir: string, plan: AdapterPlan): boolean {
  const directory = adapterDirectory(dataDir, plan);
  try {
    return (
      readFileSync(join(directory, ".installed"), "utf8") === JSON.stringify(plan) &&
      existsSync(join(directory, plan.entry)) &&
      (plan.executable || existsSync(join(directory, "adapter-entry.mjs")))
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function adapterLaunch(dataDir: string, plan: AdapterPlan): EngineDefinition["launch"] {
  const directory = adapterDirectory(dataDir, plan);
  const entry = join(directory, plan.executable ? plan.entry : "adapter-entry.mjs");
  if (plan.executable) return { command: entry, args: [] };
  // BUN_BE_BUN exposes the runtime in the compiled executable. The empty config and
  // disabled .env loading still apply when the task's cwd is an untrusted repository.
  return {
    command: process.execPath,
    args: [...bunChildArgs(dataDir, true), entry],
    env: { BUN_BE_BUN: "1" },
  };
}

const MAX_TARBALL_BYTES = 512 * 1024 * 1024;

async function downloadPackage(
  pkg: AdapterPackage,
  signal: AbortSignal,
  progress: (received: number, total: number | null) => void,
): Promise<Uint8Array> {
  const leaf = pkg.name.split("/").at(-1);
  const url = `https://registry.npmjs.org/${pkg.name}/-/${leaf}-${pkg.version}.tgz`;
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    redirect: "error",
  });
  if (!response.ok || !response.body)
    throw new Error(`Download of ${pkg.name} failed (HTTP ${response.status}).`);
  const length = Number(response.headers.get("content-length"));
  const total = Number.isSafeInteger(length) && length > 0 ? length : null;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > MAX_TARBALL_BYTES)
        throw new Error("Adapter tarball exceeds the download limit.");
      chunks.push(value);
      progress(received, total);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/** Never runs package scripts or resolves versions from the network. Errors leave no partial install. */
export async function installAdapter(
  dataDir: string,
  plan: AdapterPlan,
  onProgress: (progress: AdapterProgress) => void,
  signal = new AbortController().signal,
  download = downloadPackage,
): Promise<void> {
  if (adapterReady(dataDir, plan)) return;
  const destination = adapterDirectory(dataDir, plan);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(`${destination}.tmp-`);
  try {
    for (const [index, pkg] of plan.packages.entries()) {
      signal.throwIfAborted();
      let lastProgress = 0;
      const progress = (receivedBytes: number, totalBytes: number | null) => {
        if (receivedBytes !== 0 && Date.now() - lastProgress < 250 && receivedBytes !== totalBytes)
          return;
        lastProgress = Date.now();
        onProgress({
          state: "downloading",
          message: `Downloading adapter files (${index + 1}/${plan.packages.length})`,
          receivedBytes,
          totalBytes,
        });
      };
      progress(0, null);
      const bytes = await download(pkg, signal, progress);
      verifyIntegrity(bytes, pkg.integrity);
      onProgress({
        state: "downloading",
        message: `Unpacking adapter files (${index + 1}/${plan.packages.length})`,
        receivedBytes: bytes.length,
        totalBytes: bytes.length,
      });
      const unpack = join(temporary, ".unpack");
      await new Bun.Archive(bytes).extract(unpack);
      const source = join(unpack, "package");
      const manifest = npmManifestSchema.parse(
        JSON.parse(readFileSync(join(source, "package.json"), "utf8")),
      );
      if (manifest.name !== pkg.name || manifest.version !== pkg.version)
        throw new Error(`Unexpected package in ${pkg.name} tarball.`);
      const target = join(temporary, pkg.path);
      mkdirSync(dirname(target), { recursive: true });
      renameSync(source, target);
      rmSync(unpack, { recursive: true, force: true });
      for (const binary of ["claude", "claude.exe", "bin/codex-acp", "bin/codex-acp.exe"]) {
        const path = join(target, binary);
        if (existsSync(path)) chmodSync(path, 0o700);
      }
    }
    if (!existsSync(join(temporary, plan.entry)))
      throw new Error("Adapter archive is missing its launch file.");
    signal.throwIfAborted();
    if (!plan.executable) {
      // Do not pass BUN_BE_BUN to native Claude or to Vataha's MCP helper children.
      writeFileSync(
        join(temporary, "adapter-entry.mjs"),
        `delete process.env.BUN_BE_BUN;\nawait import(${JSON.stringify(`./${plan.entry}`)});\n`,
      );
    }
    writeFileSync(join(temporary, ".installed"), JSON.stringify(plan), { mode: 0o600 });
    try {
      renameSync(temporary, destination);
    } catch (error) {
      // Another process may have published this exact immutable version first.
      if (!adapterReady(dataDir, plan)) throw error;
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
