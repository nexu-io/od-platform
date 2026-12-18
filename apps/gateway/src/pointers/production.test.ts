import { expect, it } from "vitest";
import { imageRollout, productionWeights } from "../../../../registry/production-release.ts";
import { digest } from "../motion-metadata.ts";
import { advancePointer, initialPointer, readPointer, readState } from "./model.ts";

const image = "sha256:" + "a".repeat(64);

it.each([
  { environment: "test", app: "game", field: "gameHost" },
  { environment: "prod", app: "motion", field: "gameHost" },
  { environment: "test", app: "motion", field: "motionHost" },
  { environment: "prod", app: "game", field: "motionHost" },
])(
  "rejects $field host bindings in $environment#$app current and historical states",
  ({ field, ...scope }) => {
    const state = {
      ...readState(initialPointer(scope)),
      stable: digest("stable"),
      candidate: digest("candidate"),
      approval: "approved",
      weight: 100,
      rolloutId: imageRollout(image),
      hostFingerprint: [digest("host")],
    };
    const binding = {
      fingerprint: digest("host"),
      rolloutId: imageRollout("sha256:" + digest("next")),
      stable: state.stable,
      candidate: state.candidate,
    };
    const pointer = {
      ...initialPointer(scope),
      ...state,
      generation: 1,
      audit: [
        {
          generation: 1,
          source: "release",
          reason: "rotation",
          actor: "operator",
          at: new Date().toISOString(),
          state: { ...state, [field]: binding },
        },
      ],
    };
    expect(() => readState({ ...pointer, [field]: binding })).toThrow(/host binding|pointer state/);
    expect(() => readPointer({ ...pointer, [field]: binding }, scope)).toThrow(
      /host binding|pointer state/,
    );
    expect(() => readPointer(pointer, scope)).toThrow(/host binding|pointer state/);
  },
);

const scope = { environment: "prod", app: "game" };
const empty = initialPointer(scope);
const change = {
  actor: "operator",
  reason: "rollout",
  at: "2026-12-17T00:00:00.000Z",
  source: "release" as const,
};
const staged = {
  ...readState(empty),
  stable: digest("old"),
  emergencyFallback: digest("old"),
  candidate: digest("new"),
  approval: "review",
  hostFingerprint: [digest("shell")],
  rolloutId: imageRollout(image),
};

it("allows exactly one step in either direction or a full rollback at every stage", () => {
  expect(productionWeights).toEqual([0, 1, 5, 25, 50, 100]);
  let pointer = advancePointer(empty, 0, staged, change);
  for (const [from, weight] of productionWeights.entries()) {
    if (from) pointer = advancePointer(pointer, pointer.generation, { ...staged, weight }, change);
    const allowed = productionWeights.filter(
      (_, to) => Math.abs(from - to) === 1 || (from > 0 && to === 0),
    );
    const update = (target: number) =>
      advancePointer(pointer, pointer.generation, { ...staged, weight: target }, change);
    for (const target of allowed) {
      expect(readPointer(update(target), scope).audit.at(-1)).toMatchObject({
        ...change,
        generation: pointer.generation + 1,
        state: { ...staged, weight: target },
      });
    }
    for (const target of productionWeights.filter((n) => !allowed.includes(n)))
      expect(() => update(target)).toThrow("one production weight step");
  }
});

it("prevents a new graph, image, rule or kill change from bypassing the rollout", () => {
  expect(() => advancePointer(empty, 0, { ...staged, weight: 100 }, change)).toThrow("zero");
  const zero = advancePointer(empty, 0, staged, change);
  const one = advancePointer(zero, 1, { ...staged, weight: 1 }, change);
  for (const override of [
    { candidate: digest("replacement"), weight: 0 },
    { stable: digest("other"), emergencyFallback: digest("other") },
    { hostFingerprint: [digest("other")] },
    { rolloutId: imageRollout("sha256:" + digest("other")) },
    { rules: [{ kind: "internal" as const }] },
    { weight: 2 },
  ])
    expect(() => advancePointer(one, 2, { ...staged, weight: 5, ...override }, change)).toThrow(
      /production|host transition/,
    );
  const killed = advancePointer(
    one,
    2,
    { ...staged, weight: 1, kill: true },
    { ...change, source: "guard" },
  );
  expect(() => advancePointer(killed, 3, staged, change)).toThrow("one production");
  expect(advancePointer(killed, 3, { ...staged, kill: true }, change)).toMatchObject({
    kill: true,
    weight: 0,
  });
});

it("allows an existing full release to step down without rewriting its history", () => {
  const state = { ...staged, weight: 100 };
  const current = readPointer(
    { ...empty, ...state, generation: 1, audit: [{ ...change, generation: 1, state }] },
    scope,
  );
  const next = advancePointer(current, 1, { ...staged, weight: 50 }, change);
  expect(readPointer(next, scope).audit.map((entry) => entry.state.weight)).toEqual([100, 50]);
});
