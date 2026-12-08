import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import source from "../../../../registry/tracking/motion-source.json" with { type: "json" };
import snapshot from "../../../../registry/tracking/motion-studio.jsonl?raw";
import { createStudioSchema } from "./schema.ts";
import { matchesEventSpec, parseEventSpecs } from "./schema-validation.ts";
import { allowedInCloud, shellEvents } from "./shell-schema.ts";

const studioEvents = new Map([...parseEventSpecs(snapshot), ...shellEvents]);

const validProperties = (event: string, properties: unknown) =>
  matchesEventSpec(studioEvents.get(event), properties);

describe("Motion tracking snapshot", () => {
  it("agrees with the digest from the pinned Motion source", () => {
    const exported =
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
    expect(createHash("sha256").update(exported).digest("hex")).toBe(source.schemaSha256);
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

describe("on-demand product tracking schema", () => {
  afterEach(() => vi.useRealTimers());

  it("shares one pending read and caches the valid snapshot", async () => {
    const deferred = Promise.withResolvers<string>();
    const read = vi.fn<() => Promise<string>>(() => deferred.promise);
    const load = createStudioSchema(read);
    const pending = load();
    expect(load()).toBe(pending);
    deferred.resolve(snapshot);
    await expect(pending).resolves.toEqual(studioEvents);
    await expect(load()).resolves.toEqual(studioEvents);
    expect(read).toHaveBeenCalledOnce();
  });

  it("fails open and backs off before retrying a missing or broken asset", async () => {
    vi.useFakeTimers();
    const read = vi
      .fn<() => Promise<string | undefined>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("<html>missing</html>")
      .mockResolvedValueOnce(snapshot);
    const load = createStudioSchema(read);
    await expect(load()).resolves.toBeUndefined();
    await expect(load()).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_001);
    await expect(load()).resolves.toBeUndefined();
    vi.advanceTimersByTime(30_001);
    await expect(load()).resolves.toEqual(studioEvents);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
