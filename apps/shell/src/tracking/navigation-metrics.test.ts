import { afterEach, describe, expect, it, vi } from "vitest";
import { navigationMetrics, samplesNavigation } from "./navigation-metrics.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("navigation metrics", () => {
  it("retains the 1% cohort for the tab and disables collection at zero", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    const random = vi.spyOn(Math, "random").mockReturnValueOnce(0.009).mockReturnValue(0.01);
    expect(samplesNavigation(0.01)).toBe(true);
    expect(samplesNavigation(0.01)).toBe(true);
    expect(samplesNavigation(0)).toBe(false);
    values.clear();
    expect(samplesNavigation(0.01)).toBe(false);
    expect(random).toHaveBeenCalledTimes(2);
  });

  it("extracts non-overlapping connection phases and only known server metrics", () => {
    const nav = {
      startTime: 0,
      domainLookupStart: 1,
      domainLookupEnd: 3,
      connectStart: 3,
      secureConnectionStart: 7,
      connectEnd: 12,
      requestStart: 13,
      responseStart: 19,
      responseEnd: 23,
      domInteractive: 31,
      domContentLoadedEventStart: 33,
      domContentLoadedEventEnd: 36,
      domComplete: 40,
      loadEventStart: 40,
      loadEventEnd: 41,
      serverTiming: [
        { name: "odCountry", description: "US" },
        { name: "odColo", description: "SJC" },
        { name: "cfCacheStatus", description: "DYNAMIC" },
        { name: "odGateway", duration: 2.1, description: "private" },
        { name: "cfEdge", duration: 3.5 },
        { name: "origin", duration: 4.2 },
        { name: "other", duration: 10, description: "private" },
      ],
    } as unknown as PerformanceNavigationTiming;
    const { phases, attributes } = navigationMetrics(nav);
    expect(Object.fromEntries(phases)).toEqual({
      dns: 2,
      tcp: 4,
      tls: 5,
      ttfb: 19,
      request_wait: 6,
      response: 4,
      dom_interactive: 8,
      dom_content_loaded: 2,
      dom_content_loaded_handlers: 3,
      dom_complete: 4,
      load_handlers: 1,
      gateway: 2.1,
      cf_edge: 3.5,
      cf_origin: 4.2,
      cf_origin_connect: 13.2,
    });
    expect(attributes).toEqual({ country: "US", colo: "SJC", cache_status: "DYNAMIC" });
  });

  it.each([
    { connectStart: 7, connectEnd: 7, origin: 200, expected: 200 },
    { connectStart: 3, connectEnd: 12, origin: 0, expected: 9 },
    { connectStart: 3, connectEnd: 12, origin: undefined, expected: undefined },
    { connectStart: 3, connectEnd: 12, origin: -1, expected: undefined },
    { connectStart: 12, connectEnd: 3, origin: 200, expected: undefined },
    { connectStart: 3, connectEnd: NaN, origin: 200, expected: undefined },
  ])(
    "reports the combined timing only for a valid origin and connection: %j",
    ({ connectStart, connectEnd, origin, expected }) => {
      const nav = {
        connectStart,
        connectEnd,
        secureConnectionStart: 0,
        serverTiming: origin === undefined ? [] : [{ name: "cfOrigin", duration: origin }],
      } as unknown as PerformanceNavigationTiming;
      expect(navigationMetrics(nav).phases.get("cf_origin_connect")).toBe(expected);
    },
  );
});
