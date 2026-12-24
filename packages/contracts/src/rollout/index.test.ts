import { describe, expect, it } from "vitest";
import {
  decide,
  parseSettings,
  rolloutVectors as vectors,
  type Ids,
  type Policy,
} from "./index.ts";

const { flowId, rolloutId, revision, unit, now, endsAt } = vectors;
const tester = "a".repeat(32);
const empty = { group: null, list: undefined };
const rule = {
  rolloutId,
  stopped: false,
  include: [],
  exclude: [],
  percentage: 20,
  endsAt: new Date(endsAt).toISOString(),
};
const settings = { schemaVersion: 1, revision, rules: { [flowId]: rule } };
function parse(changes: Record<string, unknown>, policy: Policy = { unit: "operation" }) {
  return parseSettings(
    { ...settings, rules: { [flowId]: { ...rule, ...changes } } },
    flowId,
    policy,
  );
}
function choose(changes: Record<string, unknown>, ids: Ids = empty, time = now) {
  return decide(parse(changes), flowId, unit, ids, time);
}

const start = (ref: string) => choose({}, { group: ref.toLowerCase(), list: null });

describe("rollout decisions", () => {
  it.each([
    [{}, empty, now, "old", "no_unit"],
    [{ percentage: 100 }, empty, now, "new", "full"],
    [{ include: [tester], percentage: 0 }, { ...empty, list: tester }, now, "new", "included"],
    [
      { exclude: [tester], include: [tester], percentage: 100 },
      { ...empty, list: tester },
      now,
      "old",
      "excluded",
    ],
    [{ include: [tester], stopped: true }, { ...empty, list: tester }, endsAt, "old", "stopped"],
    [{ include: [tester] }, { ...empty, list: tester }, endsAt, "old", "ended"],
    [{ include: [tester] }, { group: tester, list: null }, now, "old", "not_in_bucket"],
  ] as const)("applies precedence for %j", async (changes, ids, time, variant, reason) => {
    expect(await choose(changes, ids, time)).toEqual({ variant, reason, revision });
  });
  it("normalizes operation references at the caller", async () => {
    const id = "abcdefab-abcd-4000-8000-000000000002";

    expect(await start(id.toUpperCase())).toEqual(await start(id));
  });
  it("rejects unknown units even at full rollout", async () => {
    const unknown = "visitor" as typeof unit;
    expect(
      parse({ percentage: 100 }, { unit: unknown, isListId: () => true } as Policy).state,
    ).toBe("invalid");
    expect(await decide(parse({ percentage: 100 }), flowId, unknown, empty, now)).toEqual({
      variant: "old",
      reason: "rule_invalid",
      revision,
    });
  });
  it("uses verified workspace IDs for both inputs", async () => {
    const parsed = parse(
      { percentage: 50, include: ["w1"] },
      { unit: "workspace", isListId: (id) => id === "w1" },
    );
    expect(await decide(parsed, flowId, "workspace", { group: "w1", list: "w1" }, now)).toEqual({
      variant: "new",
      reason: "included",
      revision,
    });
  });
});
describe("settings", () => {
  it.each([
    null,
    {},
    { ...settings, extra: 1 },
    { ...settings, schemaVersion: 2 },
    { ...settings, revision: 12 },
    { ...settings, revision: "1e2" },
    { ...settings, rules: [] },
  ])("rejects untrusted envelopes %j", async (input) => {
    const parsed = parseSettings(input, flowId, { unit: "operation" });
    expect(await decide(parsed, flowId, unit, empty, now)).toEqual({
      variant: "old",
      reason: "rule_invalid",
      revision: null,
    });
  });
  it.each([
    { percentage: "20" },
    { percentage: 50 },
    { percentage: 1 },
    { extra: true },
    { stopped: 0 },
    { rolloutId: " " },
    { include: [tester.toUpperCase()] },
    { exclude: [1] },
    { exclude: null },
    { include: Array(51).fill(tester) },
    { endsAt: "2027-02-29T00:00:00Z" },
    { endsAt: "2027-01-01T00:00:00" },
  ])("isolates invalid fields %j", async (changes) => {
    expect(await choose(changes)).toEqual({ variant: "old", reason: "rule_invalid", revision });
  });
  it("preserves large revisions and distinguishes absent and malformed entries", async () => {
    const large = "9007199254740993";
    const read = (id: string) =>
      parseSettings({ ...settings, revision: large, rules: { ...settings.rules, bad: {} } }, id, {
        unit: "operation",
      });
    expect(read(flowId)).toMatchObject({ state: "valid", revision: large, value: { endsAt } });
    expect(read("bad")).toEqual({ state: "invalid", revision: large });
    expect(await decide(read("constructor"), "constructor", unit, empty, now)).toEqual({
      variant: "old",
      reason: "rule_missing",
      revision: large,
    });
  });
});
