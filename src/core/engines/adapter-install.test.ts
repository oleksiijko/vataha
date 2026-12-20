import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBus } from "../bus";
import { openDatabase } from "../db/db";
import {
  adapterDirectory,
  adapterReady,
  configureAdapters,
  installAdapter,
  verifyIntegrity,
} from "./adapter-install";
import { type AdapterPlan, adapterPlans } from "./adapter-lock";
import { createEngineRegistry, fakeEngine } from "./registry";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const integrity = (bytes: Uint8Array) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "vataha-adapters-"));
  directories.push(directory);
  const bytes = new Uint8Array(
    await new Bun.Archive(
      {
        "package/package.json": JSON.stringify({ name: "fixture", version: "1.0.0" }),
        "package/index.js": "console.log('fixture');",
      },
      { compress: "gzip" },
    ).bytes(),
  );
  const plan: AdapterPlan = {
    name: "fixture",
    version: "1.0.0",
    packages: [
      {
        name: "fixture",
        version: "1.0.0",
        integrity: integrity(bytes),
        path: "node_modules/fixture",
      },
    ],
    entry: "node_modules/fixture/index.js",
    executable: false,
    approximateMB: 1,
  };
  return { directory, bytes, plan };
}

test("SHA-512 rejects corrupted bytes and malformed integrity", () => {
  const bytes = new TextEncoder().encode("archive");
  verifyIntegrity(bytes, integrity(bytes));
  expect(() => verifyIntegrity(new Uint8Array([1]), integrity(bytes))).toThrow("integrity check");
  expect(() => verifyIntegrity(bytes, "sha256-wrong")).toThrow("Invalid SHA-512");
});

test("lockfile resolves nested pinned dependencies and native layouts on all release targets", () => {
  const text = readFileSync(join(import.meta.dir, "../../../bun.lock"), "utf8");
  for (const platform of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]) {
    const plans = adapterPlans(text, platform);
    const claude = plans["claude-code"];
    expect(claude?.version).toBe("0.117.0");
    expect(claude?.packages.find((pkg) => pkg.name === "diff")).toMatchObject({
      version: "9.0.0",
      path: "node_modules/@agentclientprotocol/claude-agent-acp/node_modules/diff",
    });
    expect(
      claude?.packages.filter((pkg) => pkg.name.startsWith("@anthropic-ai/claude-agent-sdk-")),
    ).toHaveLength(1);
    expect(plans.codex?.entry).toEndWith(
      platform.startsWith("win32") ? "bin/codex-acp.exe" : "bin/codex-acp",
    );
  }
  expect(() =>
    adapterPlans(text.replace(/sha512-t6ks[^"]+/, "sha256-bad"), "darwin-arm64"),
  ).toThrow();
  expect(() => adapterPlans("{ packages: {} }", "darwin-arm64")).toThrow();
});

test("install publishes only a complete verified tree, then reuses it without downloading", async () => {
  const { directory, bytes, plan } = await fixture();
  const destination = adapterDirectory(directory, plan);
  let downloads = 0;
  await installAdapter(
    directory,
    plan,
    () => {
      expect(existsSync(destination)).toBe(false);
    },
    undefined,
    async () => {
      downloads++;
      expect(existsSync(destination)).toBe(false);
      return bytes;
    },
  );
  expect(adapterReady(directory, plan)).toBe(true);
  expect(readFileSync(join(destination, "adapter-entry.mjs"), "utf8")).toContain(
    "delete process.env.BUN_BE_BUN",
  );
  await installAdapter(
    directory,
    plan,
    () => {},
    undefined,
    async () => {
      downloads++;
      return bytes;
    },
  );
  expect(downloads).toBe(1);
  expect(readdirSync(join(directory, "adapters"))).toEqual(["fixture@1.0.0"]);
});

test("integrity failure or offline interruption removes staging and allows retry", async () => {
  const { directory, bytes, plan } = await fixture();
  for (const download of [
    async () => new Uint8Array([1]),
    async () => {
      throw new Error("offline");
    },
  ]) {
    await expect(installAdapter(directory, plan, () => {}, undefined, download)).rejects.toThrow();
    expect(adapterReady(directory, plan)).toBe(false);
    expect(readdirSync(join(directory, "adapters"))).toEqual([]);
  }
  await installAdapter(
    directory,
    plan,
    () => {},
    undefined,
    async () => bytes,
  );
  expect(adapterReady(directory, plan)).toBe(true);
});

test("concurrent installs publish the same complete version", async () => {
  const { directory, bytes, plan } = await fixture();
  await Promise.all(
    [1, 2].map(() =>
      installAdapter(
        directory,
        plan,
        () => {},
        undefined,
        async () => bytes,
      ),
    ),
  );
  expect(adapterReady(directory, plan)).toBe(true);
  expect(readdirSync(join(directory, "adapters"))).toEqual(["fixture@1.0.0"]);
});

test("a failure after unpacking a dependency never publishes a partial tree", async () => {
  const { directory, bytes, plan } = await fixture();
  const first = plan.packages[0];
  if (!first) throw new Error("Missing fixture package");
  plan.packages.push({ ...first, name: "second", path: "node_modules/second" });
  let calls = 0;
  await expect(
    installAdapter(
      directory,
      plan,
      () => {},
      undefined,
      async () => {
        if (++calls === 2) throw new Error("Connection lost");
        return bytes;
      },
    ),
  ).rejects.toThrow("Connection lost");
  expect(calls).toBe(2);
  expect(readdirSync(join(directory, "adapters"))).toEqual([]);
});

test("a verified tarball still has to contain the expected package and entry", async () => {
  const { directory, bytes, plan } = await fixture();
  const pkg = plan.packages[0];
  if (!pkg) throw new Error("Missing fixture package");
  pkg.version = "2.0.0";
  await expect(
    installAdapter(
      directory,
      plan,
      () => {},
      undefined,
      async () => bytes,
    ),
  ).rejects.toThrow("Unexpected package");
  expect(adapterReady(directory, plan)).toBe(false);
  pkg.version = "1.0.0";
  plan.entry = "node_modules/fixture/missing.js";
  await expect(
    installAdapter(
      directory,
      plan,
      () => {},
      undefined,
      async () => bytes,
    ),
  ).rejects.toThrow("launch file");
  expect(readdirSync(join(directory, "adapters"))).toEqual([]);
});

test("engine status never downloads silently and an explicit retry publishes progress and readiness", async () => {
  const { directory, bytes, plan } = await fixture();
  configureAdapters({ fake: plan });
  const db = openDatabase(directory);
  const bus = createBus();
  const registry = createEngineRegistry({
    db,
    bus,
    dataDir: directory,
    builtins: [fakeEngine()],
    detect: async () => ({
      installed: true,
      version: "fixture",
      problem: null,
      loggedIn: null,
      notice: null,
      checkedAt: Date.now(),
    }),
  });
  const request = spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
  const error = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const states: string[] = [];
  const off = bus.on("engine.updated", ({ engine }) => {
    if (engine.adapter) states.push(engine.adapter.state);
    if (engine.adapter?.state === "error") error.resolve();
    if (engine.adapter?.state === "ready") ready.resolve();
  });
  try {
    await registry.refresh("fake");
    expect(registry.get("fake")?.adapter?.state).toBe("missing");
    expect(registry.get("fake")?.status?.installed).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(registry.downloadAdapter("fake").adapter?.state).toBe("downloading");
    registry.downloadAdapter("fake");
    await error.promise;
    expect(request).toHaveBeenCalledTimes(1);
    expect(registry.get("fake")?.adapter?.message).toContain("Check your connection and retry");
    await Bun.sleep(1); // Let the failed request leave the in-flight map before Retry.
    request.mockResolvedValue(new Response(bytes));
    registry.downloadAdapter("fake");
    await ready.promise;
    expect(registry.get("fake")?.adapter?.state).toBe("ready");
    expect(states).toContain("downloading");
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    off();
    await registry.dispose();
    db.close();
    request.mockRestore();
    configureAdapters({});
  }
});
