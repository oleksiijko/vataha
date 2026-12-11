import { describe, expect, test } from "bun:test";
import { assetName, hostTarget, packageTargetSchema } from "./install";

describe("release assets", () => {
  test("all five targets have stable executable and checksum names", () => {
    expect(packageTargetSchema.options.map(assetName)).toEqual([
      "vataha-darwin-arm64",
      "vataha-darwin-x64",
      "vataha-linux-x64",
      "vataha-linux-arm64",
      "vataha-windows-x64.exe",
    ]);
    expect(assetName(hostTarget("win32", "x64"))).toBe("vataha-windows-x64.exe");
    expect(hostTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(hostTarget("linux", "arm64")).toBe("linux-arm64");
  });
  test("unsupported platforms cannot select a misleading asset", () => {
    expect(() => hostTarget("win32", "arm64")).toThrow();
    expect(() => hostTarget("freebsd", "x64")).toThrow();
    expect(() => packageTargetSchema.parse("../../other")).toThrow();
  });
});
