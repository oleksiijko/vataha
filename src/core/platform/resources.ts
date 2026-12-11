import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

let root: string | null = null;

export function resourcePath(relative: string): string | null {
  return root === null ? null : join(root, relative);
}

export function isPackaged(): boolean {
  return root !== null;
}

/** The generated entry embeds immutable assets; native children need real disk paths. */
export async function installResources(
  files: Record<string, string>,
  dataDir: string,
  fingerprint: string,
): Promise<void> {
  const destination = join(dataDir, "runtime", fingerprint);
  // Control commands and MCP helpers do not need the UI or native adapters on disk.
  const withoutAssets = [
    "fake-engine",
    "fake-cli",
    "mcp-shim",
    "launch-stdio",
    "status",
    "stop",
    "open",
    "logs",
    "autostart",
    "--help",
    "--version",
    "-h",
    "-v",
  ];
  if (withoutAssets.includes(process.argv[2] ?? "") || process.argv.includes("--background")) {
    root = destination;
    return;
  }
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  for (const [name, embedded] of Object.entries(files)) {
    const target = join(destination, name);
    const bytes = await Bun.file(embedded).bytes();
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (existsSync(target)) {
      const existing = createHash("sha256")
        .update(await Bun.file(target).bytes())
        .digest("hex");
      if (existing === digest) continue;
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${process.pid}.tmp`;
    try {
      await Bun.write(temporary, bytes);
      chmodSync(temporary, name.startsWith("bin/") ? 0o700 : 0o600);
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  root = destination;
}
