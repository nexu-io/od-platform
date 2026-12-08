import { browserStorage } from "../storage/persistence.ts";
import { storageKey } from "@opendesignai/contracts";

const sampleKey = storageKey("shell", "navigation-sample");
const cacheStatuses = new Set([
  "HIT",
  "MISS",
  "EXPIRED",
  "STALE",
  "BYPASS",
  "REVALIDATED",
  "UPDATING",
  "DYNAMIC",
  "NONE",
  "UNKNOWN",
]);
const serverDurations = new Map([
  ["odGateway", "gateway"],
  ["cfEdge", "cf_edge"],
  ["edge", "cf_edge"],
  ["cfOrigin", "cf_origin"],
  ["origin", "cf_origin"],
  ["cfWorker", "cf_worker"],
]);

export function samplesNavigation(rate: number) {
  if (rate === 0) return false;
  try {
    const storage = browserStorage("session");
    const saved = storage.getItem(sampleKey);
    let bucket = saved === null ? NaN : Number(saved);
    if (!(bucket >= 0 && bucket < 1)) {
      bucket = Math.random();
      storage.setItem(sampleKey, String(bucket));
    }
    return bucket < rate;
  } catch {
    // fail-open: a tab that cannot retain its cohort skips navigation sampling.
    return false;
  }
}

export function navigationMetrics(nav: PerformanceNavigationTiming) {
  const tlsStart = nav.secureConnectionStart;
  const phases = new Map<string, number>([
    ["dns", nav.domainLookupEnd - nav.domainLookupStart],
    ["tcp", (tlsStart || nav.connectEnd) - nav.connectStart],
    ["ttfb", nav.responseStart - nav.startTime],
    ["request_wait", nav.responseStart - nav.requestStart],
    ["response", nav.responseEnd - nav.responseStart],
    ["dom_interactive", nav.domInteractive - nav.responseEnd],
    ["dom_content_loaded", nav.domContentLoadedEventStart - nav.domInteractive],
    ["dom_content_loaded_handlers", nav.domContentLoadedEventEnd - nav.domContentLoadedEventStart],
    ["dom_complete", nav.domComplete - nav.domContentLoadedEventEnd],
    ["load_handlers", nav.loadEventEnd - nav.loadEventStart],
  ]);
  if (tlsStart > 0) phases.set("tls", nav.connectEnd - tlsStart);
  const attributes = { country: "unknown", colo: "unknown", cache_status: "unknown" };
  for (const { name, description, duration } of nav.serverTiming ?? []) {
    if (name === "odCountry" && /^(?:[A-Z]{2}|T1)$/.test(description)) {
      attributes.country = description;
    } else if (name === "odColo" && /^[A-Z]{3}$/.test(description)) {
      attributes.colo = description;
    } else if (
      (name === "cfCacheStatus" || name === "cdn-cache") &&
      cacheStatuses.has(description)
    ) {
      attributes.cache_status = description;
    }
    const phase = serverDurations.get(name);
    if (phase && Number.isFinite(duration) && duration >= 0) phases.set(phase, duration);
  }
  const origin = phases.get("cf_origin");
  const connect = nav.connectEnd - nav.connectStart;
  if (origin !== undefined && Number.isFinite(connect) && connect >= 0) {
    phases.set("cf_origin_connect", origin + connect);
  }
  return { phases, attributes };
}
