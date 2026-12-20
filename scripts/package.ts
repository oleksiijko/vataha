import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { adapterPlans } from "../src/core/engines/adapter-lock";
import { assetName, hostTarget, packageTargetSchema } from "../src/shared/install";

const root = resolve(import.meta.dir, "..");

async function run(argv: string[], cwd = root): Promise<void> {
  const child = Bun.spawn(argv, { cwd, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`Packaging command failed: ${argv.join(" ")}`);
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
  const work = mkdtempSync(join(tmpdir(), "vataha-package-"));
  try {
    const output = join(root, "dist/release", assetName(target));
    mkdirSync(dirname(output), { recursive: true });
    const plans = adapterPlans(readFileSync(join(root, "bun.lock"), "utf8"), platformTarget);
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
      // Preserve Ink's guarded optional import instead of bundling absent development tools.
      "--external=*devtools.js",
    ];
    await run([process.execPath, "run", "build"]);

    const files: Record<string, string> = {
      "licenses/Vataha-LICENSE": join(root, "LICENSE"),
      "licenses/THIRD_PARTY_NOTICES.md": join(root, "THIRD_PARTY_NOTICES.md"),
    };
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
import { configureAdapters } from ${JSON.stringify(join(root, "src/core/engines/adapter-install.ts"))};
import { dispatchEmbeddedScript } from ${JSON.stringify(join(root, "src/core/platform/embedded-scripts.ts"))};
import { homedir } from "node:os";
import { join, resolve } from "node:path";
try {
  await installResources({${entries.join(",\n")}}, resolve(process.env.VATAHA_DATA_DIR?.trim() || join(homedir(), process.env.VATAHA_DEV_UI?.trim() ? ".vataha-dev" : ".vataha")), ${JSON.stringify(fingerprint.digest("hex"))});
  configureAdapters(${JSON.stringify(plans)});
  if (!await dispatchEmbeddedScript(process.argv)) {
    await import(${JSON.stringify(join(root, "src/cli/index.ts"))});
  }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
`,
    );
    await run(
      [...compile, "--tsconfig-override", join(root, "tsconfig.json"), entry, "--outfile", output],
      work,
    );
    const checksum = createHash("sha256").update(readFileSync(output)).digest("hex");
    writeFileSync(`${output}.sha256`, `${checksum}  ${assetName(target)}\n`);
    console.log(`Built ${output}\nChecksum: ${output}.sha256`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  await packageApp();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
