import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentColorSchema } from "@shared/contracts";

/*
 * An avatar's initial is drawn in the agent's hue on a tile of that hue at --agent-tint, and
 * the tile sits on any surface, including a selected row (accent). The initial must reach
 * 4.5:1 against the tile on every one of them, in both themes.
 */

const css = readFileSync(join(import.meta.dir, "styles.css"), "utf8");

/** The custom properties declared directly in the rule for `selector`. */
function tokens(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  const body = css.slice(start, css.indexOf("}", start));
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m): [string, string] => [
      m[1] ?? "",
      (m[2] ?? "").trim(),
    ]),
  );
}

type Rgb = [number, number, number];

function hsl(value: string): Rgb {
  const match = /^hsl\(([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\)$/.exec(value);
  if (!match) throw new Error(`not an hsl() colour: ${value}`);
  const [h, s, l] = [Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100];
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

function luminance([r, g, b]: Rgb): number {
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const BACKGROUNDS = ["background", "surface", "surface-2", "raised", "accent"];

describe("agent avatar colours", () => {
  for (const [theme, selector] of [
    ["light", ":root"],
    ["dark", ".dark"],
  ] as const) {
    test(`every initial reads at 4.5:1 on its tile in the ${theme} theme`, () => {
      const light = tokens(":root");
      const own = tokens(selector);
      const token = (name: string) => {
        const value = own.get(name) ?? light.get(name);
        if (!value) throw new Error(`no --${name}`);
        return value;
      };
      const tint = Number.parseFloat(token("agent-tint")) / 100;
      const failures: string[] = [];
      for (const color of agentColorSchema.options) {
        const initial = hsl(token(`agent-${color}`));
        for (const name of BACKGROUNDS) {
          const under = hsl(token(name));
          // color-mix(in srgb, hue tint%, transparent) laid over the background.
          const tile = initial.map((v, i) => v * tint + (under[i] ?? 0) * (1 - tint)) as Rgb;
          const ratio = contrast(initial, tile);
          if (ratio < 4.5) failures.push(`${color} on ${name}: ${ratio.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });
  }
});
