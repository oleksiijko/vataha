import { expect, test } from "bun:test";
import pkg from "../../package.json" with { type: "json" };
import { verifyChecksum, verifyReleaseTag } from "../../scripts/release";

test("release tags match the package version exactly", () => {
  expect(() => verifyReleaseTag(`v${pkg.version}`)).not.toThrow();
  for (const tag of [undefined, pkg.version, "v999.0.0", `v${pkg.version}-extra`]) {
    expect(() => verifyReleaseTag(tag)).toThrow("Release tag must be");
  }
});

test("checksums bind both the executable bytes and filename", () => {
  const bytes = new TextEncoder().encode("abc");
  const checksum =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  vataha-test\n";
  expect(() => verifyChecksum("vataha-test", bytes, checksum)).not.toThrow();
  expect(() => verifyChecksum("vataha-other", bytes, checksum)).toThrow("Checksum mismatch");
  expect(() => verifyChecksum("vataha-test", new Uint8Array(), checksum)).toThrow(
    "Checksum mismatch",
  );
});
