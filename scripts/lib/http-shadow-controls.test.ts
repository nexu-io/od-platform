import { describe, expect, it } from "vitest";
import { json } from "./contract-index.ts";
import { shadowControls, summarizeShadowControls } from "./http-shadow-controls.ts";

describe("shadow calibration controls", () => {
  it("has nine independently labeled mutations in each direction", () => {
    const { base, cases } = shadowControls();
    expect(cases.filter((row) => row.expected === "compatible")).toHaveLength(9);
    expect(cases.filter((row) => row.expected === "incompatible")).toHaveLength(9);
    expect(new Set(cases.map((row) => row.id)).size).toBe(18);
    expect(cases.every((row) => json(row.spec) !== json(base))).toBe(true);
    expect(new Set(cases.map((row) => json(row.spec))).size).toBe(18);
    expect(shadowControls()).toEqual({ base, cases });
  });
  it("keeps request-only mutations independent from response schemas", () => {
    const { base, cases } = shadowControls();
    for (const id of ["B02", "B05", "B06", "C04", "C05", "C06", "C07", "C08"]) {
      expect(
        cases.find((row) => row.id === id)!.spec.paths["/fixture/echo"].post.responses,
      ).toEqual(base.paths["/fixture/echo"].post.responses);
    }
  });
  it("separates incorrect comparisons from indeterminate evidence", () => {
    expect(
      summarizeShadowControls([
        { expected: "compatible", actual: "incompatible" },
        { expected: "incompatible", actual: "compatible" },
        { expected: "compatible", actual: "indeterminate" },
        { expected: "compatible", actual: "compatible" },
        { expected: "incompatible", actual: "incompatible" },
      ]),
    ).toEqual({
      compatibleControls: 3,
      breakingControls: 2,
      falseBlocks: 1,
      falseAllows: 1,
      indeterminate: 1,
    });
  });
});
