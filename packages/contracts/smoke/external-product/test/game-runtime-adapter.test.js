// @vitest-environment node
import Ajv2020 from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import schema from "@opendesignai/contracts/schema/feature-tree.v1.json" with { type: "json" };
import transcript from "../runtime-decisions.fixture.json" with { type: "json" };
import { createRuntimeFixtureAdapter } from "../types/game-runtime-adapter.ts";

const { time, nodeId, disabled, enabled, excluded, killed } = transcript;
afterEach(() => vi.unstubAllGlobals());

it("consumes separately generated local snapshots and evaluated decisions, not copied evaluator code", () => {
  const validate = new Ajv2020({ strict: true }).compile(schema);
  for (const sample of [disabled, enabled, excluded, killed]) {
    const snapshot = JSON.parse(sample.bytes);
    expect(validate(snapshot.tree)).toBe(true);
    expect(sample.reply.expiresAt).toBe(snapshot.expiresAt);
    expect(createHash("sha256").update(sample.bytes).digest("hex")).toBe(
      sample.registration.digest,
    );
    expect(sample.reply).toMatchObject(sample.registration);
  }
});

const surfaces = {
  global(host) {
    vi.stubGlobal("fixtureRuntimeSdk", Object.freeze(host));
    return globalThis.fixtureRuntimeSdk;
  },
  inline(host) {
    return (() => Object.freeze({ ...host }))();
  },
};

it.each(Object.entries(surfaces))(
  "keeps %s fixture consumers compatible and defaults old hosts off",
  (_, expose) => {
    const oldHost = expose({ existingModule: () => "unchanged" });
    const events = [];
    const oldAdapter = createRuntimeFixtureAdapter(
      oldHost,
      nodeId,
      () => time,
      (e) => events.push(e),
    );
    expect(oldHost.existingModule()).toBe("unchanged");
    expect(oldAdapter.decision()).toEqual({ value: false, reason: "DISABLED" });
    expect(Object.keys(oldHost)).toEqual(["existingModule"]);

    let reply = disabled.reply;
    const host = expose({ ...oldHost, readFeatureDecision: () => reply });
    const adapter = createRuntimeFixtureAdapter(
      host,
      nodeId,
      () => time,
      (e) => events.push(e),
    );
    for (const [sample, value] of [
      [disabled, false],
      [enabled, true],
      [killed, false],
      [enabled, false],
    ]) {
      reply = sample.reply;
      expect(adapter.decision().value).toBe(value);
    }
    expect(host.existingModule()).toBe("unchanged");
    expect(oldHost.existingModule()).toBe("unchanged");
    expect(events.map(({ value }) => value)).toEqual([false, false, true, false, false]);
    expect(events[2]).toEqual({
      value: true,
      reason: "STATIC",
      generation: enabled.registration.generation,
      digest: enabled.registration.digest,
      nodeId,
      observedAt: new Date(time).toISOString(),
    });
  },
);

it("does not retain an allow on expiry, changed scope, conflict or unavailable host", () => {
  let reply = enabled.reply;
  let now = time;
  const report = vi.fn();
  const adapter = createRuntimeFixtureAdapter(
    { readFeatureDecision: () => reply },
    nodeId,
    () => now,
    report,
  );
  expect(adapter.decision().value).toBe(true);
  reply = excluded.reply;
  expect(adapter.decision().value).toBe(false);
  reply = { ...enabled.reply, digest: "b".repeat(64) };
  expect(adapter.decision().value).toBe(false);
  reply = enabled.reply;
  now = enabled.reply.expiresAt;
  expect(adapter.decision().value).toBe(false);
  reply = undefined;
  expect(adapter.decision().value).toBe(false);
  expect(report.mock.calls.map(([event]) => event.value)).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  reply = enabled.reply;
  now = time;
  adapter.dispose();
  expect(adapter.decision().value).toBe(false);
  expect(report).toHaveBeenCalledTimes(5);
});

it.each([
  undefined,
  null,
  {},
  { ...enabled.reply, environment: "prod" },
  { ...enabled.reply, plane: "workbench" },
  { ...enabled.reply, nodeId: "other" },
  { ...enabled.reply, generation: undefined },
  { ...enabled.reply, digest: undefined },
  { ...enabled.reply, expiresAt: undefined },
  { ...enabled.reply, reason: "ERROR" },
])("fails closed on malformed or wrong-context response %j", (reply) => {
  const adapter = createRuntimeFixtureAdapter(
    { readFeatureDecision: () => reply },
    nodeId,
    () => time,
    vi.fn(),
  );
  expect(adapter.decision().value).toBe(false);
});

it("fails closed if runtime reader throws and emits no caller-provided fields", () => {
  const report = vi.fn();
  const host = { readFeatureDecision: () => ({ ...enabled.reply, accountId: "ignored" }) };
  const adapter = createRuntimeFixtureAdapter(host, nodeId, () => time, report);
  expect(adapter.decision().value).toBe(true);
  expect(report.mock.lastCall[0]).not.toHaveProperty("accountId");
  host.readFeatureDecision = () => {
    throw new Error("offline");
  };
  expect(adapter.decision()).toEqual({ value: false, reason: "ERROR" });
});

it.each([undefined, "", "invalid/node", ".example"])(
  "rejects invalid pinned node %j before reading",
  (badNode) => {
    const readFeatureDecision = vi.fn(() => ({ ...enabled.reply, nodeId: badNode }));
    const report = vi.fn();
    const adapter = createRuntimeFixtureAdapter(
      { readFeatureDecision },
      badNode,
      () => time,
      report,
    );
    expect(adapter.decision()).toEqual({ value: false, reason: "ERROR" });
    expect(readFeatureDecision).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  },
);

it("does not advance the generation watermark on an expired reply", () => {
  let reply = { ...enabled.reply, generation: enabled.reply.generation + 100, expiresAt: time };
  const adapter = createRuntimeFixtureAdapter(
    { readFeatureDecision: () => reply },
    nodeId,
    () => time,
    vi.fn(),
  );
  expect(adapter.decision().value).toBe(false);
  reply = enabled.reply;
  expect(adapter.decision().value).toBe(true);
});
