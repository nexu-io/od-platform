// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createPersistence } from "../storage/persistence.ts";
import { oneTapAttribution } from "./attribution.ts";

afterEach(() => vi.restoreAllMocks());

it("uses the URL when cached and cookie attribution are malformed", () => {
  const storage = createPersistence().shell;
  storage.set("auth.one-tap-attribution", "{");
  vi.spyOn(document, "cookie", "get").mockReturnValue("od_attr=%");
  vi.spyOn(location, "search", "get").mockReturnValue("?utm_source=newsletter");
  const attribution = oneTapAttribution(storage);
  expect(attribution.collect()).toEqual({
    attribution: { landingPath: location.pathname, utmSource: "newsletter" },
  });
  attribution.capture();
  expect(storage.get("auth.one-tap-attribution")).toBe(
    JSON.stringify({ utmSource: "newsletter", landingPath: location.pathname }),
  );
});

it("keeps URL attribution available when capture cannot read or write storage", () => {
  const storage = createPersistence({
    open() {
      throw new Error("storage is blocked");
    },
  }).shell;
  vi.spyOn(location, "search", "get").mockReturnValue("?utm_source=newsletter");
  const attribution = oneTapAttribution(storage);
  expect(() => attribution.capture()).not.toThrow();
  expect(attribution.collect()).toEqual({
    attribution: { landingPath: location.pathname, utmSource: "newsletter" },
  });
});
