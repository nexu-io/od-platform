import { describe, expect, it } from "vitest";
import { validateDevRuntimeOptions } from "./index.ts";

describe("validateDevRuntimeOptions", () => {
  it("accepts a product with a local app and no service URL", () => {
    expect(
      validateDevRuntimeOptions({ product: "motion", appUrl: "http://localhost:5173" }),
    ).toEqual([]);
  });

  it("reports every invalid field", () => {
    expect(
      validateDevRuntimeOptions({ product: "Motion", appUrl: "nope", serviceUrl: "also nope" }),
    ).toHaveLength(3);
  });
});
