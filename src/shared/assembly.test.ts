import { describe, expect, test } from "bun:test";
import { dependencyCycle } from "./assembly";
import { newAssemblySchema } from "./contracts";

const part = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });

describe("dependencyCycle", () => {
  test("none in a chain, a fan-in or a list without dependencies", () => {
    expect(dependencyCycle([])).toBeNull();
    expect(dependencyCycle([part("a"), part("b", "a"), part("c", "b")])).toBeNull();
    expect(dependencyCycle([part("a"), part("b"), part("c", "a", "b")])).toBeNull();
  });

  test("names the ids around a cycle, the first repeated at the end", () => {
    expect(dependencyCycle([part("a", "a")])).toEqual(["a", "a"]);
    expect(dependencyCycle([part("a", "b"), part("b", "a")])).toEqual(["a", "b", "a"]);
    expect(dependencyCycle([part("x"), part("a", "c"), part("b", "a"), part("c", "b")])).toEqual([
      "a",
      "c",
      "b",
      "a",
    ]);
  });

  test("a dependency on an unknown id is not a cycle", () => {
    expect(dependencyCycle([part("a", "gone"), part("b", "a")])).toBeNull();
  });
});

describe("newAssemblySchema", () => {
  const input = (parts: unknown[]) => ({ sourceTaskId: "aaaaaaaaaaaa", parts });
  const messages = (value: unknown) => {
    const result = newAssemblySchema.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  };

  test("fills the defaults", () => {
    expect(newAssemblySchema.parse(input([{ ref: "api", prompt: "Build the API" }]))).toEqual({
      sourceTaskId: "aaaaaaaaaaaa",
      contract: "",
      start: false,
      parts: [{ ref: "api", prompt: "Build the API", dependsOn: [] }],
    });
  });

  test("refuses repeated refs, unknown and own dependencies, and cycles", () => {
    expect(
      messages(
        input([
          { ref: "api", prompt: "x" },
          { ref: "api", prompt: "y" },
        ]),
      ),
    ).toContain('Two parts are named "api"');
    expect(messages(input([{ ref: "ui", prompt: "x", dependsOn: ["api"] }]))).toContain(
      'No part is named "api"',
    );
    expect(messages(input([{ ref: "ui", prompt: "x", dependsOn: ["ui"] }]))).toContain(
      "A part cannot depend on itself",
    );
    expect(
      messages(
        input([
          { ref: "api", prompt: "x", dependsOn: ["ui"] },
          { ref: "ui", prompt: "y", dependsOn: ["api"] },
        ]),
      ),
    ).toContain("These parts wait for each other: api → ui → api");
  });

  test("needs at least one part", () => {
    expect(newAssemblySchema.safeParse(input([])).success).toBe(false);
  });
});
