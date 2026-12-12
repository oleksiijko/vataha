import { expect, test } from "bun:test";
import { dispatchEmbeddedScript } from "./embedded-scripts";

test("dispatches every embedded helper before CLI parsing and preserves its arguments", async () => {
  for (const name of ["fake-engine", "fake-cli", "launch-stdio", "mcp-shim"] as const) {
    const argv = ["vataha", "/$bunfs/root/entry", name, "--version"];
    const calls: string[] = [];
    const loader = async () => {
      calls.push(name);
    };
    const loaders = {
      "fake-engine": loader,
      "fake-cli": loader,
      "launch-stdio": loader,
      "mcp-shim": loader,
    };
    expect(await dispatchEmbeddedScript(argv, loaders)).toBe(true);
    expect(calls).toEqual([name]);
    expect(argv.slice(2)).toEqual(name === "mcp-shim" ? [name, "--version"] : ["--version"]);
  }
  expect(await dispatchEmbeddedScript(["vataha", "entry", "start"])).toBe(false);
  expect(await dispatchEmbeddedScript(["vataha", "entry", "toString"])).toBe(false);
});

test("embedded launch errors propagate to the executable's error handler", async () => {
  const fail = async () => {
    throw new Error("launch failed");
  };
  await expect(
    dispatchEmbeddedScript(["vataha", "entry", "fake-cli"], {
      "fake-engine": fail,
      "fake-cli": fail,
      "launch-stdio": fail,
      "mcp-shim": fail,
    }),
  ).rejects.toThrow("launch failed");
});
