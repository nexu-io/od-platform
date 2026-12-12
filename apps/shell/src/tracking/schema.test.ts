import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import source from "../../../../registry/tracking/motion-source.json" with { type: "json" };
import { allowedInCloud, defaultEntrypoint } from "./delivery-policy.ts";
import { validName, validProperties } from "./schema.ts";

describe("tracking envelope", () => {
  it("keeps the old event snapshot as migration data, not a shell schema", () => {
    const snapshot = readFileSync(
      new URL("../../../../registry/tracking/motion-studio.jsonl", import.meta.url),
    );
    expect(createHash("sha256").update(snapshot).digest("hex")).toBe(source.schemaSha256);
  });

  it("accepts product-owned events and scalar properties", () => {
    expect(validName("alpha_probe_clicked")).toBe(true);
    expect(validProperties({ control: "tracking", duration: 0.3, complete: true })).toBe(true);
    expect(validProperties({})).toBe(true);
    expect(defaultEntrypoint("fixture-alpha", false)).toBe("fixture-alpha");
    expect(defaultEntrypoint("motion", false)).toBe("studio");
  });

  it.each(["", "private event", "a".repeat(129)])("rejects malformed names: %s", (event) => {
    expect(validName(event)).toBe(false);
  });

  it.each([
    { product: "other" },
    { entrypoint: "other" },
    { value: { nested: true } },
    { value: NaN },
    { value: "a".repeat(513) },
    { value: "a\nb" },
    { "invalid key": true },
  ])("rejects invalid properties: %j", (properties) => {
    expect(validProperties(properties)).toBe(false);
  });

  it("keeps legacy cloud delivery policy from affecting other products", () => {
    expect(allowedInCloud("motion", false, "surface_view", { area: "template_card" })).toBe(false);
    expect(allowedInCloud("motion", false, "surface_view", { area: "campaign_banner" })).toBe(true);
    expect(allowedInCloud("motion", false, "alpha_probe_clicked", {})).toBe(false);
    expect(allowedInCloud("fixture-alpha", false, "alpha_probe_clicked", {})).toBe(true);
  });
});
