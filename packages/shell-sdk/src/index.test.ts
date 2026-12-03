import { describe, expect, it } from "vitest";
import { missingCapabilities } from "./index.ts";

describe("missingCapabilities", () => {
  const offered = new Map([
    ["session", 1],
    ["i18n", 1],
  ]);

  it("is empty when every required capability is offered at the same major version", () => {
    expect(missingCapabilities(["session@1", "i18n@1"], offered)).toEqual([]);
  });

  it("reports capabilities that are absent or offered at another major version", () => {
    expect(missingCapabilities(["session@2", "billing@1"], offered)).toEqual([
      "session@2",
      "billing@1",
    ]);
  });
});
