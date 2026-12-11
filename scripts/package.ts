import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { assetName, hostTarget, packageTargetSchema } from "../src/shared/install";

const root = resolve(import.meta.dir, "..");

async function run(argv: string[]): Promise<void> {
  const child = Bun.spawn(argv, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`Packaging command failed: ${argv.join(" ")}`);
}

function packageDirectory(name: string): string {
  try {
    return dirname(Bun.resolveSync(`${name}/package.json`, root));
  } catch (error) {
    throw new Error(
      `Missing target dependency ${name}. Install dependencies on the target OS/architecture, then run package there.`,
      { cause: error },
    );
  }
}

async function packageApp(): Promise<void> {
  const [argument, ...extra] = process.argv.slice(2);
  if (extra.length)
    throw new Error(
      "Usage: bun run package [darwin-arm64|darwin-x64|linux-x64|linux-arm64|windows-x64]",
    );
  const target = argument
    ? packageTargetSchema.parse(argument)
    : hostTarget(process.platform, process.arch);
  const platformTarget = target.replace("windows", "win32");
  const extension = target.startsWith("windows") ? ".exe" : "";
  const work = join(root, "dist/package", target);
  const output = join(root, "dist/release", assetName(target));
  mkdirSync(work, { recursive: true });
  mkdirSync(dirname(output), { recursive: true });
  const adapter = packageDirectory("@agentclientprotocol/claude-agent-acp");
  const claude = packageDirectory(`@anthropic-ai/claude-agent-sdk-${platformTarget}`);
  const codex = packageDirectory(`@zed-industries/codex-acp-${platformTarget}`);
  const codexManifest = z
    .object({ bin: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync(join(codex, "package.json"), "utf8")));
  const codexBin = Object.values(codexManifest.bin)[0];
  if (!codexBin) throw new Error("Codex ACP package has no executable.");
  const compile = [
    process.execPath,
    "build",
    "--compile",
    `--target=bun-${target}`,
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    "--compile-exec-argv=--no-env-file",
    "--env=disable",
  ];
  const adapterEntry = join(work, "claude-entry.ts");
  writeFileSync(
    adapterEntry,
    `import { dirname } from "node:path";\nimport { useBundledClaudeCli } from ${JSON.stringify(join(adapter, "dist/claude-cli.js"))};\nuseBundledClaudeCli(dirname(process.execPath));\ntry { await import(${JSON.stringify(join(adapter, "dist/index.js"))}); } catch (error) { console.error(error); process.exit(1); }\n`,
  );
  const adapterBinary = join(work, `claude-agent-acp${extension}`);
  await run([...compile, adapterEntry, "--outfile", adapterBinary]);
  await run([process.execPath, "run", "build"]);

  const files: Record<string, string> = {
    [`bin/claude-agent-acp${extension}`]: adapterBinary,
    [`bin/claude${extension}`]: join(claude, `claude${extension}`),
    [`bin/codex-acp${extension}`]: join(codex, codexBin),
    "licenses/Vataha-LICENSE": join(root, "LICENSE"),
    "licenses/THIRD_PARTY_NOTICES.md": join(root, "THIRD_PARTY_NOTICES.md"),
  };
  for (const [name, directory] of [
    ["claude-agent-acp", adapter],
    ["claude", claude],
    ["codex-acp", codex],
  ] as const) {
    for (const filename of readdirSync(directory).filter((name) =>
      /^(LICENSE|NOTICE|README)/i.test(name),
    )) {
      files[`licenses/${name}/${filename}`] = join(directory, filename);
    }
  }
  for (const directory of ["web", "migrations"]) {
    const source =
      directory === "web" ? join(root, "dist/web") : join(root, "src/core/db/migrations");
    for (const name of new Bun.Glob("**/*").scanSync({ cwd: source, onlyFiles: true }))
      files[`${directory}/${name.replaceAll("\\", "/")}`] = join(source, name);
  }
  const fingerprint = createHash("sha256");
  const imports: string[] = [];
  const entries: string[] = [];
  for (const [name, path] of Object.entries(files)) {
    if (!existsSync(path)) throw new Error(`Missing packaged resource: ${path}`);
    fingerprint.update(name).update(readFileSync(path));
    const variable = `asset${imports.length}`;
    imports.push(`import ${variable} from ${JSON.stringify(path)} with { type: "file" };`);
    entries.push(`${JSON.stringify(name)}: ${variable}`);
  }
  const entry = join(work, "entry.ts");
  writeFileSync(
    entry,
    `${imports.join("\n")}
import { installResources } from ${JSON.stringify(join(root, "src/core/platform/resources.ts"))};
import { homedir } from "node:os";
import { join, resolve } from "node:path";
try {
  await installResources({${entries.join(",\n")}}, resolve(process.env.VATAHA_DATA_DIR?.trim() || join(homedir(), process.env.VATAHA_DEV_UI?.trim() ? ".vataha-dev" : ".vataha")), ${JSON.stringify(fingerprint.digest("hex"))});
  if (process.argv[2] === "launch-stdio") {
    process.argv.splice(2, 1);
    await import(${JSON.stringify(join(root, "src/core/engines/exec/launch-stdio.ts"))});
  } else {
    await import(${JSON.stringify(join(root, "src/cli/index.ts"))});
  }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
`,
  );
  await run([...compile, entry, "--outfile", output]);
  const checksum = createHash("sha256").update(readFileSync(output)).digest("hex");
  writeFileSync(`${output}.sha256`, `${checksum}  ${assetName(target)}\n`);
  console.log(`Built ${output}\nChecksum: ${output}.sha256`);
}

try {
  await packageApp();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
