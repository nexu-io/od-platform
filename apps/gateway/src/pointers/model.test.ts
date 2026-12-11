import { expect, it } from "vitest";
import {
  initialPointer,
  selectedRelease,
  type ReleaseAudience,
  type ReleaseState,
} from "./model.ts";

const state: ReleaseState = {
  ...initialPointer({ environment: "test", app: "motion" }),
  stable: "a".repeat(64),
  candidate: "b".repeat(64),
  rolloutId: "rollout-v1",
  weight: 50,
};
const visitor = { statisticsConsent: true, subject: { kind: "visitor", id: "visitor-1" } } as const;
const account = { statisticsConsent: true, subject: { kind: "account", id: "account-1" } } as const;

it("uses kill, consent, targeting, then percentage in strictly descending precedence", () => {
  const targeted: ReleaseState = {
    ...state,
    weight: 0,
    rules: [{ kind: "internal" }, { kind: "country", countries: ["US"] }],
  };
  expect(selectedRelease(targeted, { ...account, internal: true })).toBe(state.candidate);
  expect(selectedRelease(targeted, { ...visitor, country: "US" })).toBe(state.candidate);
  expect(selectedRelease(targeted, { ...visitor, internal: true })).toBe(state.stable);
  expect(selectedRelease(targeted, { ...account, country: "CA" })).toBe(state.stable);
  expect(selectedRelease({ ...targeted, weight: 100 })).toBe(state.stable);
  expect(
    selectedRelease(
      { ...targeted, weight: 100 },
      { ...account, internal: true, statisticsConsent: false },
    ),
  ).toBe(state.stable);
  expect(selectedRelease({ ...targeted, kill: true }, { ...account, internal: true })).toBe(
    state.emergencyFallback,
  );
  expect(selectedRelease({ ...state, weight: 100 }, visitor)).toBe(state.candidate);
  expect(selectedRelease({ ...state, weight: 0 }, visitor)).toBe(state.stable);
});

it("buckets 100,000 subjects monotonically, within 0.5pp at every integer threshold, identically across replicas", () => {
  const counts = Array.from({ length: 101 }, () => 0);
  let swapped = 0;
  const replica = structuredClone(state);
  for (let i = 0; i < 100_000; i++) {
    const audience: ReleaseAudience = {
      statisticsConsent: true,
      subject: { kind: i % 2 === 0 ? "account" : "visitor", id: String(i) },
    };
    const assigned = selectedRelease(state, audience);
    if (assigned !== selectedRelease(replica, audience)) throw new Error("Replica mismatch");
    if (assigned !== selectedRelease({ ...state, rolloutId: "rollout-v2" }, audience)) swapped++;
    // Binary search for the first admitting integer weight, then verify its adjacent thresholds.
    let lo = 0;
    let hi = 100;
    while (lo < hi) {
      const weight = Math.floor((lo + hi) / 2);
      if (selectedRelease({ ...state, weight }, audience) === state.candidate) hi = weight;
      else lo = weight + 1;
    }
    if (
      lo < 1 ||
      selectedRelease({ ...state, weight: lo - 1 }, audience) !== state.stable ||
      selectedRelease({ ...state, weight: lo }, audience) !== state.candidate ||
      (lo < 100 && selectedRelease({ ...state, weight: lo + 1 }, audience) !== state.candidate)
    )
      throw new Error("Nonmonotone bucket");
    counts[lo]!++;
  }
  let cumulative = 0;
  let maxDeviation = 0;
  for (const [weight, count] of counts.entries()) {
    cumulative += count;
    maxDeviation = Math.max(maxDeviation, Math.abs(cumulative / 1_000 - weight));
  }
  expect(maxDeviation).toBeLessThanOrEqual(0.5);
  expect(swapped).toBeGreaterThan(45_000);
  expect(swapped).toBeLessThan(55_000);
  console.log(JSON.stringify({ fixture: "release-bucket-100k", maxDeviation, swapped }));
}, 15_000);
