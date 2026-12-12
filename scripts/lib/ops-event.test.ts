import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import { expect, it } from "vitest";

function load(path: string) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

const schema = load("../../registry/ops-event.schema.json");
const validator = new Ajv2020({ strict: true });
const v1 = validator.compile(schema);
const examples = load("../../fixtures/ops/events.v1.json");
const [attempt, terminal, settlement, readback] = examples;

it("pins the v1 wire examples including explicit nulls and independent app and surface", () => {
  expect(examples.map((event: { kind: string }) => event.kind)).toEqual([
    "attempt",
    "terminal",
    "settlement",
    "readback",
  ]);
  for (const event of examples) {
    expect(v1(event)).toBe(true);
    for (const key of Object.keys(event)) {
      const partial = { ...event };
      delete partial[key];
      expect(v1(partial)).toBe(false);
    }
    for (const key of ["user_id", "url", "email", "cookie", "token", "payload", "unexpected"])
      expect(v1({ ...event, [key]: null })).toBe(false);
  }
});

it("rejects incompatible versions, misplaced fields, free text and producer mismatches", () => {
  for (const patch of [
    { schema_version: 0 },
    { schema_version: 2 },
    { kind: "http_request_completed" },
    { env: "preview" },
    { event_time_ms: 1800000000 },
    { deadline_ms: 1.5 },
    { release_generation: -1 },
    { service: "game-worker" },
    { service: "motion" },
    { service: "amr" },
    { workspace_ref: null },
    { operation_ref: "customer@example.invalid" },
    { request_id: "/private/game" },
    { project_ref: "?key=value" },
    { result: "failed" },
    { cohort: "customer" },
    { release: "main" },
    { operation: "/private" },
  ])
    expect(v1({ ...attempt, ...patch })).toBe(false);
  expect(v1({ ...terminal, reason: "raw error" })).toBe(false);
  expect(v1({ ...terminal, result: "ok" })).toBe(false);
  expect(v1({ ...settlement, service: "game" })).toBe(false);
  expect(v1({ ...settlement, settlement_state: "paid" })).toBe(false);
  expect(v1({ ...readback, service: "amr" })).toBe(false);
  expect(v1({ ...readback, writer_match: true })).toBe(false);
});

it("checks authenticated scope and chronology separately from JSON shape", () => {
  function inScope(event: Record<string, unknown>, producer: string) {
    if (
      !v1(event) ||
      event.service !== producer ||
      event.env !== attempt.env ||
      event.region !== attempt.region ||
      event.workspace_ref !== attempt.workspace_ref ||
      event.app !== attempt.app ||
      event.operation_ref !== attempt.operation_ref ||
      event.operation !== attempt.operation ||
      event.surface !== attempt.surface ||
      Number(event.event_time_ms) < attempt.event_time_ms
    )
      return false;
    if (event.kind === "attempt") return Number(event.deadline_ms) > Number(event.event_time_ms);
    return event.kind !== "settlement" || event.execution_workspace_ref === event.workspace_ref;
  }
  for (const event of examples) expect(inScope(event, event.service)).toBe(true);
  expect(inScope(settlement, "game")).toBe(false);
  expect(inScope({ ...terminal, env: "prod" }, terminal.service)).toBe(false);
  expect(inScope({ ...attempt, deadline_ms: attempt.event_time_ms }, attempt.service)).toBe(false);
  expect(inScope({ ...terminal, event_time_ms: attempt.event_time_ms - 1 }, terminal.service)).toBe(
    false,
  );
  expect(inScope({ ...settlement, execution_workspace_ref: terminal.job_ref }, "amr")).toBe(false);
});

const nextSchema = structuredClone(schema);
nextSchema.properties.schema_version.const = 2;
nextSchema.$defs.readback.properties.receipt_verified = { type: "boolean" };
nextSchema.$defs.readback.required.push("receipt_verified");
const next = validator.compile(nextSchema);
const upgraded = { ...readback, schema_version: 2, receipt_verified: true };

type WireEvent = Record<string, unknown> & { schema_version: number };

function replay(batch: WireEvent[]) {
  const versions = new Map<number, WireEvent>();
  for (const event of batch) {
    const validate = event.schema_version === 1 ? v1 : next;
    if (!validate(event)) return "quarantine";
    const prior = versions.get(event.schema_version);
    if (prior && !isDeepStrictEqual(prior, event)) return "quarantine";
    versions.set(event.schema_version, event);
  }
  const old = versions.get(1);
  const current = versions.get(2);
  if (!current) return "hold";
  const { receipt_verified, ...common } = current;
  if (old && !isDeepStrictEqual(old, { ...common, schema_version: 1 })) return "quarantine";
  return receipt_verified ? [current] : "hold";
}

it("replays dual delivery to old and upgraded readers, preferring N once in either order", () => {
  expect(v1(readback)).toBe(true);
  expect(v1(upgraded)).toBe(false);
  expect(next(readback)).toBe(false);
  expect(replay([readback])).toBe("hold");
  expect(replay([upgraded])).toEqual([upgraded]);
  for (const batch of [
    [readback, upgraded, upgraded],
    [upgraded, readback, readback],
  ])
    expect(replay(batch)).toEqual([upgraded]);
});

it("quarantines same-version conflicts and cross-version changes to a logical receipt", () => {
  for (const patch of [
    { workspace_ref: attempt.project_ref },
    { operation_ref: terminal.job_ref },
    { event_time_ms: readback.event_time_ms + 1 },
    { acl_match: "fail" },
    { app: "design" },
  ]) {
    const conflict = { ...readback, ...patch };
    expect(v1(conflict)).toBe(true);
    expect(replay([readback, conflict])).toBe("quarantine");
    expect(replay([upgraded, conflict])).toBe("quarantine");
  }
  expect(replay([{ ...upgraded, schema_version: 3 }])).toBe("quarantine");
});
