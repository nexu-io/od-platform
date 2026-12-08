import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import source from "../../../../registry/tracking/motion-source.json" with { type: "json" };
import { studioEvents } from "./schema.ts";
import { matchesEventSpec } from "./schema-validation.ts";
import { allowedInCloud, shellEvents } from "./shell-schema.ts";

const validProperties = (event: string, properties: unknown) =>
  matchesEventSpec(studioEvents.get(event), properties);

describe("Motion tracking snapshot", () => {
  it("agrees with the digest from the pinned Motion source", () => {
    const snapshot =
      ["motion-studio", "motion-shell"]
        .flatMap((file) =>
          readFileSync(
            new URL(`../../../../registry/tracking/${file}.jsonl`, import.meta.url),
            "utf8",
          )
            .trimEnd()
            .split("\n"),
        )
        .toSorted((a, b) => {
          const [left] = JSON.parse(a) as [string];
          const [right] = JSON.parse(b) as [string];
          return left < right ? -1 : left > right ? 1 : 0;
        })
        .join("\n") + "\n";
    expect(createHash("sha256").update(snapshot).digest("hex")).toBe(source.schemaSha256);
    expect(studioEvents.size).toBeGreaterThan(0);
    expect(source.commit).toMatch(/^[a-f0-9]{40}$/);
  });

  it("does not admit an MCP-only event from the cloud list into the Studio schema", () => {
    expect(source.cloudEvents).toContain("provider_setup_opened");
    expect(studioEvents.has("provider_setup_opened")).toBe(false);
  });

  it.each([
    { event: "session_start", properties: {} },
    { event: "unhandled_error", properties: { error_name: "TypeError", lineno: 10, colno: 2 } },
    { event: "unhandled_promise_rejection", properties: { error_name: "AbortError" } },
    { event: "error_cap_reached", properties: { count: 51 } },
    { event: "rejection_cap_reached", properties: { count: 51 } },
    {
      event: "composition_asset_error_filtered",
      properties: { error_name: "OtherError", total_filtered: 1 },
    },
    { event: "abort_rejection_filtered", properties: { total_filtered: 1 } },
  ])("accepts the shell's $event properties", ({ event, properties }) => {
    expect(validProperties(event, properties)).toBe(true);
    expect(matchesEventSpec(shellEvents.get(event), properties)).toBe(true);
  });

  it("rejects unknown events and unknown, missing or invalid properties", () => {
    expect(
      validProperties("traversal_without_index", { from_has_index: true, to_has_index: false }),
    ).toBe(false);
    expect(validProperties("constructor", {})).toBe(false);
    expect(
      validProperties("unhandled_error", { error_name: "TypeError", filename: "unexpected" }),
    ).toBe(false);
    expect(validProperties("error_cap_reached", {})).toBe(false);
    expect(validProperties("error_cap_reached", { count: -1 })).toBe(false);
  });

  it("drops high-volume surface areas under the cloud policy", () => {
    expect(allowedInCloud("surface_view", { area: "template_card" })).toBe(false);
    expect(allowedInCloud("surface_view", { area: "template_series_card" })).toBe(false);
    expect(allowedInCloud("surface_view", { area: "campaign_banner" })).toBe(true);
  });
});
