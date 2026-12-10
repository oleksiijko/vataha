import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../styles.css"), "utf8");

/** The value of `name` in the block that starts with `selector {`. */
function token(selector: string, name: string): string {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("\n}", start));
  const match = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (start < 0 || !match?.[1]) throw new Error(`${name} is not set in ${selector}`);
  return match[1].trim();
}

/** WCAG relative luminance of `hsl(h s% l%)`. */
function luminance(hsl: string): number {
  const match = hsl.match(/^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/);
  if (!match) throw new Error(`not an hsl() colour: ${hsl}`);
  const [h, s, l] = [Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100];
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe("switch", () => {
  test("the off track uses its own token", () => {
    const source = readFileSync(join(import.meta.dir, "switch.tsx"), "utf8");
    expect(source).toContain("data-unchecked:bg-control-off");
  });

  for (const theme of [":root", ".dark"]) {
    test(`the off track stands out 3:1 from every surface (${theme})`, () => {
      const off = token(theme, "--control-off");
      for (const surface of ["--background", "--surface", "--raised"]) {
        expect(contrast(off, token(theme, surface))).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
