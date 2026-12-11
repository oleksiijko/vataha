import { expect, test } from "bun:test";
import { formatFigure, tipHref } from "./advisor-model";

test("unreported figures stay unknown while measured zero is visible", () => {
  const figure = { value: null, reason: "No usage", sample: 0 };
  expect(formatFigure(figure, "number")).toBe("—");
  expect(formatFigure({ ...figure, value: 0 }, "duration")).toBe("0 m");
  expect(formatFigure({ ...figure, value: 0.8 }, "share")).toBe("80%");
  expect(formatFigure({ ...figure, value: 11400000 }, "duration")).toBe("3 h 10 m");
  expect(formatFigure({ ...figure, value: 12000 }, "number")).toBe("12,000");
});

test("check-command tips reach the project's settings without rewriting unrelated destinations", () => {
  expect(tipHref("/settings?section=projects&project=prj000000001")).toBe(
    "/projects/prj000000001?view=settings",
  );
  expect(tipHref("/agents?agent=agt000000001")).toBe("/agents?agent=agt000000001");
  expect(tipHref("/settings?section=projects")).toBe("/settings?section=projects");
});
