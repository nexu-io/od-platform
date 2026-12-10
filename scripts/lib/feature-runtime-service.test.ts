import { expect, it } from "vitest";
import { hostErr, hostOk } from "../../packages/contracts/src/bridge.ts";
import { isRecord } from "../../registry/motion-delivery.ts";
import { fixture, key, registered, time } from "../fixtures/feature-evaluation.ts";
import { createTestFlagProvider } from "../../registry/feature-evaluation.ts";
import { readJson } from "../../packages/contracts/src/json-read.ts";
type Registration = Parameters<typeof createTestFlagProvider>[1];

type Source = { bytes: string; registration: Registration };
const capable = ["storage@1", "cloudSave@1"];
const sessions = new Map([
  ["qa-good", { accountId: "qa-1", organizations: ["org-1"], capabilities: capable }],
  ["qa-other", { accountId: "qa-2", organizations: ["org-1"], capabilities: capable }],
  ["qa-wrong-org", { accountId: "qa-1", organizations: ["org-2"], capabilities: capable }],
  ["qa-old-host", { accountId: "qa-1", organizations: ["org-1"], capabilities: ["storage@1"] }],
  ["qa-v2-host", { accountId: "qa-1", organizations: ["org-1"], capabilities: ["cloudSave@2"] }],
  ["qa-malformed", { accountId: "", organizations: [], capabilities: capable }],
]);
const works = [
  { id: "work-1", version: "v1", owner: "qa-1" },
  { id: "work-1", version: "v2", owner: "qa-1" },
  { id: "work-2", version: "v1", owner: "qa-1" },
  { id: "work-3", version: "v1", owner: "qa-2" },
];

function runtimeService(
  read: () => Source | undefined,
  clock = () => time,
  bounds = { environment: "test", productEnabled: true, save: true },
) {
  let observed: Registration | undefined;
  const data = new Map<string, string>();
  return {
    write(proposal: unknown) {
      const parsed = readJson(proposal, "fixture write");
      const input = parsed.ok ? parsed.value : undefined;
      if (
        !isRecord(input) ||
        Object.keys(input).length !== 4 ||
        !["sessionRef", "workId", "version", "value"].every((field) =>
          Object.hasOwn(input, field),
        ) ||
        typeof input.sessionRef !== "string" ||
        typeof input.workId !== "string" ||
        typeof input.version !== "string" ||
        typeof input.value !== "string" ||
        input.value.length > 128
      )
        return hostErr("INVALID_PARAMS", "Invalid fixture write");
      const actor = sessions.get(input.sessionRef);
      const work = works.find((item) => item.id === input.workId && item.version === input.version);
      if (!actor || !work || actor.accountId !== work.owner)
        return hostErr("UNAUTHORIZED", "Verified subject and work required");
      if (!actor.capabilities.includes("cloudSave@1"))
        return hostErr("UNSUPPORTED", "Unsupported host");
      try {
        const source = read();
        if (
          !isRecord(source) ||
          typeof source.bytes !== "string" ||
          !isRecord(source.registration) ||
          source.registration.plane !== "runtime" ||
          !Number.isSafeInteger(source.registration.generation) ||
          source.registration.generation < 1 ||
          typeof source.registration.digest !== "string" ||
          !/^[a-f0-9]{64}$/.test(source.registration.digest)
        )
          return hostErr("UNSUPPORTED", "No verified snapshot");
        const pin = source.registration;
        if (
          observed &&
          (pin.generation < observed.generation ||
            (pin.generation === observed.generation && pin.digest !== observed.digest))
        )
          return hostErr("UNSUPPORTED", "Stale or conflicting snapshot");
        const decision = createTestFlagProvider(source.bytes, pin, clock).resolveBooleanEvaluation(
          key,
          false,
          {
            environment: bounds.environment,
            plane: "runtime",
            productId: "example",
            productEnabled: bounds.productEnabled,
            coarseFlags: { save: bounds.save },
            capabilities: actor.capabilities,
            identity: {
              accountId: actor.accountId,
              organizations: actor.organizations,
              work: { id: work.id, version: work.version },
            },
          },
        );
        if (decision.reason !== "ERROR")
          observed = { generation: pin.generation, digest: pin.digest, plane: pin.plane };
        if (!decision.value)
          return hostErr(
            decision.reason === "ERROR" ? "UNSUPPORTED" : "POLICY_DENIED",
            "Feature not authorized",
          );
        data.set(JSON.stringify([work.id, work.version, actor.accountId]), input.value);
        return hostOk(null);
      } catch {
        return hostErr("UNSUPPORTED", "Snapshot unavailable");
      }
    },
    persisted: () => [...data.values()],
    keys: () => [...data.keys()],
  };
}

const request = { sessionRef: "qa-good", workId: "work-1", version: "v1", value: "first" };
const denied = { ok: false, error: { code: "POLICY_DENIED" } };

it("checks runtime authorization at service execution, retaining prior committed data when killed", () => {
  const snapshot = fixture();
  snapshot.flags[key] = false;
  let source = registered(snapshot);
  const service = runtimeService(() => source);
  expect(service.write(request)).toMatchObject(denied);
  expect(service.persisted()).toEqual([]);
  snapshot.flags[key] = true;
  snapshot.generation++;
  source = registered(snapshot);
  expect(service.write(request)).toEqual(hostOk(null));
  expect(service.persisted()).toEqual(["first"]);
  snapshot.kills.push("example.persist");
  snapshot.generation++;
  source = registered(snapshot);
  expect(service.write({ ...request, value: "second" })).toMatchObject(denied);
  expect(service.persisted()).toEqual(["first"]);
});

it.each([
  [{ sessionRef: "missing" }, "UNAUTHORIZED"],
  [{ sessionRef: "qa-other" }, "UNAUTHORIZED"],
  [{ sessionRef: "qa-other", workId: "work-3" }, "POLICY_DENIED"],
  [{ sessionRef: "qa-wrong-org" }, "POLICY_DENIED"],
  [{ sessionRef: "qa-old-host" }, "UNSUPPORTED"],
  [{ sessionRef: "qa-v2-host" }, "UNSUPPORTED"],
  [{ sessionRef: "qa-malformed" }, "UNAUTHORIZED"],
  [{ workId: "work-2" }, "POLICY_DENIED"],
  [{ version: "v2" }, "POLICY_DENIED"],
  [{ version: "missing" }, "UNAUTHORIZED"],
  [{ identity: { accountId: "qa-1" } }, "INVALID_PARAMS"],
] as const)("refuses unverified or unapproved service invocation %j", (patch, code) => {
  const service = runtimeService(() => registered());
  expect(service.write({ ...request, ...patch })).toMatchObject({ ok: false, error: { code } });
  expect(service.persisted()).toEqual([]);
});

it("rejects stale verified generations and conflicts after observing a kill", () => {
  const snapshot = fixture();
  let source: Source | undefined = registered(snapshot);
  const old = source;
  const service = runtimeService(() => source);
  expect(service.write(request)).toEqual(hostOk(null));
  snapshot.kills.push(key);
  snapshot.generation++;
  const current = registered(snapshot);
  source = current;
  expect(service.write({ ...request, value: "next" })).toMatchObject(denied);
  source = old;
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  source = { ...old, registration: current.registration };
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  expect(service.persisted()).toEqual(["first"]);
});

it("fails closed after committed data when the reader partitions or its lease expires", () => {
  let now = time;
  let source: Source | undefined = registered();
  let offline = false;
  const service = runtimeService(
    () => {
      if (offline) throw new Error("offline");
      return source;
    },
    () => now,
  );
  expect(service.write(request)).toEqual(hostOk(null));
  offline = true;
  expect(service.write({ ...request, value: "second" })).toMatchObject({
    ok: false,
    error: { code: "UNSUPPORTED" },
  });
  offline = false;
  source = undefined;
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  source = registered();
  now += 60_000;
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  expect(service.persisted()).toEqual(["first"]);
});

it.each([
  null,
  42,
  {},
  { ...request, value: 42 },
  { ...request, value: "x".repeat(129) },
  { ...request, capabilities: ["cloudSave@1"] },
  { ...request, organizations: ["org-1"] },
  { ...request, environment: "test" },
])("rejects malformed caller data %j", (input) => {
  const service = runtimeService(() => registered());
  expect(service.write(input)).toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
  expect(service.persisted()).toEqual([]);
});

it.each([
  { environment: "prod", productEnabled: true, save: true },
  { environment: "test", productEnabled: false, save: true },
  { environment: "test", productEnabled: true, save: false },
])("enforces trusted service bounds %j", (bounds) => {
  const service = runtimeService(
    () => registered(),
    () => time,
    bounds,
  );
  expect(service.write(request)).toMatchObject(denied);
  expect(service.persisted()).toEqual([]);
});

it("does not confer resource ownership through a broader feature allowlist", () => {
  const snapshot = fixture();
  for (const scope of Object.values(snapshot.scopes)) scope.accounts.push("qa-2");
  const service = runtimeService(() => registered(snapshot));
  expect(service.write({ ...request, sessionRef: "qa-other" })).toMatchObject({
    ok: false,
    error: { code: "UNAUTHORIZED" },
  });
  expect(service.persisted()).toEqual([]);
});

it("keeps two published editions isolated when the registered allowlist changes", () => {
  const snapshot = fixture();
  let source = registered(snapshot);
  const service = runtimeService(() => source);
  expect(service.write(request)).toEqual(hostOk(null));
  for (const scope of Object.values(snapshot.scopes))
    scope.works = [{ id: "work-1", version: "v2" }];
  snapshot.generation++;
  source = registered(snapshot);
  expect(service.write({ ...request, version: "v2", value: "second" })).toEqual(hostOk(null));
  expect(service.write(request)).toMatchObject(denied);
  expect(service.persisted()).toEqual(["first", "second"]);
  expect(service.keys()).toEqual([
    JSON.stringify(["work-1", "v1", "qa-1"]),
    JSON.stringify(["work-1", "v2", "qa-1"]),
  ]);
});

it("does not accept unverified generations or let them advance the observed waterline", () => {
  const initial = fixture();
  let source = registered(initial);
  const service = runtimeService(() => source);
  expect(service.write(request)).toEqual(hostOk(null));
  const invalid = fixture();
  invalid.generation = 99;
  invalid.kills.push("missing");
  source = registered(invalid);
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  source = registered(fixture("workbench"));
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  initial.generation++;
  source = registered(initial);
  expect(service.write({ ...request, value: "second" })).toEqual(hostOk(null));
  initial.flags[key] = false;
  source = registered(initial);
  expect(service.write(request)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  expect(service.persisted()).toEqual(["second"]);
});
