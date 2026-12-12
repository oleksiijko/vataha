import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunChildArgs } from "./bun-child";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function runResourceFixture(command: string, body: string) {
  const directory = mkdtempSync(join(tmpdir(), "vataha-resources-"));
  directories.push(directory);
  const source = join(directory, "embedded.txt");
  const entry = join(directory, "fixture.ts");
  writeFileSync(source, "embedded content");
  writeFileSync(
    entry,
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { installResources, resourcePath, isPackaged } from ${JSON.stringify(join(import.meta.dir, "resources.ts"))};
const directory = ${JSON.stringify(directory)};
const files = { "web/index.html": ${JSON.stringify(source)}, "bin/adapter": ${JSON.stringify(source)} };
try { ${body} } catch (error) { console.error(error); process.exitCode = 1; }
`,
  );
  const child = Bun.spawn([process.execPath, ...bunChildArgs(directory), entry, command], {
    cwd: directory,
    env: { ...process.env, VATAHA_DATA_DIR: directory },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(error).toBe("");
  expect(code).toBe(0);
  return out.trim();
}

test("resources extract, reuse and repair altered cache bytes", async () => {
  expect(
    await runResourceFixture(
      "start",
      `
    await installResources(files, directory, "fixture");
    const file = resourcePath("web/index.html");
    if (!file || readFileSync(file, "utf8") !== "embedded content") throw new Error("Missing UI");
    writeFileSync(file, "corrupt");
    await installResources(files, directory, "fixture");
    if (readFileSync(file, "utf8") !== "embedded content") throw new Error("Cache not repaired");
    if (!existsSync(resourcePath("bin/adapter"))) throw new Error("Missing native adapter");
    console.log(isPackaged());
  `,
    ),
  ).toBe("true");
});

test("status marks packaged routing without extracting resources", async () => {
  expect(
    await runResourceFixture(
      "status",
      `
    await installResources(files, directory, "fixture");
    console.log(isPackaged() && !existsSync(resourcePath("web/index.html")));
  `,
    ),
  ).toBe("true");
});
