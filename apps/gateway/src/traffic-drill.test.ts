import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTrafficDrillStore } from "./traffic-drill.ts";

const { query, end, configs } = vi.hoisted(() => ({
  query: vi.fn<(...args: unknown[]) => Promise<{ rows: { value: unknown }[] }>>(),
  end: vi.fn<() => Promise<void>>(),
  configs: [] as unknown[],
}));
vi.mock("pg", () => ({
  Pool: class {
    constructor(config: unknown) {
      configs.push(config);
    }
    query = query;
    end = end;
    on() {}
  },
}));
const epoch = 1 + Math.floor(Date.now() / 2_592_000_000);
const now = Date.now();
const grant = {
  grantHash: "a".repeat(64),
  grantKeyVersion: epoch,
  generation: 2,
  visitorHash: "b".repeat(64),
  keyVersion: epoch,
  issuedAtMs: now - 1000,
  absoluteExpiresAtMs: now - 1000 + 2_592_000_000,
  expiresAtMs: now + 100_000,
  accountLinkAllowed: true,
};
const completion = {
  env: "test" as const,
  service: "od-gateway" as const,
  eventKind: "completion" as const,
  requestId: "88888888-8888-4888-8888-888888888888",
  eventTimeMs: now,
  hostGroup: "apps" as const,
  routeGroup: "document" as const,
  routeNamespace: "motion_web",
  routeId: "shell.document",
  expectedRouteId: "shell.document",
  routeMatched: true,
  status: 404,
  outcome: "completed",
  errorOrigin: "gateway",
  clientType: "browser_likely",
  authState: "authenticated",
  authKind: "browser_session",
  keyVersion: epoch,
};
const identity = {
  visitorHash: grant.visitorHash,
  accountHash: "c".repeat(64),
  sessionHash: "d".repeat(64),
  keyVersion: epoch,
  accountGeneration: 1,
};
const gate = { trustedSynthetic: true as const, grant };
const makeStore = () =>
  createTrafficDrillStore({
    writer: "fixture1",
    grant: "fixture2",
    authority: "fixture3",
    ca: "fixture-ca",
  });
function result(value: unknown) {
  query.mockResolvedValue({ rows: [{ value }] });
}
function bound() {
  const args = query.mock.calls.at(-1)?.[1];
  if (!Array.isArray(args)) throw new Error("missing SQL arguments");
  return args.map((value: unknown) =>
    typeof value === "string" && value.startsWith("{") ? JSON.parse(value) : value,
  );
}

describe("restricted synthetic traffic store", () => {
  beforeEach(() => {
    query.mockReset();
    end.mockReset();
    end.mockResolvedValue(undefined);
    configs.length = 0;
  });

  it("pins TLS and least-privilege roles and rejects ungated or invalid canonical facts", async () => {
    const store = makeStore();
    expect(configs).toEqual(
      ["writer", "grant", "authority"].map((role) =>
        expect.objectContaining({
          host: "od-traffic-drill-db.od-test.svc.cluster.local",
          database: "traffic_drill",
          user: `od_${role}`,
          ssl: { ca: "fixture-ca", rejectUnauthorized: true },
          max: 2,
        }),
      ),
    );
    expect(await store.record({ completion, gate: { trustedSynthetic: false }, identity })).toBe(
      "unavailable",
    );
    expect(
      await store.record({
        completion: { ...completion, routeId: "arbitrary-user-path" },
        gate,
        identity,
      }),
    ).toBe("unavailable");
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps the denominator for trusted synthetic unknown, strips all identity", async () => {
    result("unknown");
    const store = makeStore();
    expect(
      await store.record({ completion, gate: { trustedSynthetic: true, grant: null }, identity }),
    ).toBe("unknown");
    expect(bound()).toEqual([
      { ...completion, authState: "unknown", authKind: "unknown" },
      null,
      null,
    ]);
  });

  it("projects only approved fields and never writes session or grant raw extras", async () => {
    result("accepted");
    const store = makeStore();
    const eventWithExtra = { ...completion, rawCookie: "synthetic-unapproved" };
    const grantWithExtra = { ...grant, rawCookie: "synthetic-unapproved" };
    const identityWithExtra = { ...identity, rawUserId: "synthetic-unapproved" };
    expect(
      await store.record({
        completion: eventWithExtra,
        gate: { ...gate, grant: grantWithExtra },
        identity: identityWithExtra,
      }),
    ).toBe("accepted");
    expect(bound()).toEqual([
      completion,
      { grantHash: grant.grantHash, grantKeyVersion: epoch, generation: 2 },
      {
        visitorHash: identity.visitorHash,
        accountHash: identity.accountHash,
        keyVersion: epoch,
        accountGeneration: 1,
      },
    ]);
  });

  it("rejects wrong epoch and program credential hashes; account consent is separate", async () => {
    result("unknown");
    const store = makeStore();
    await store.record({ completion, gate, identity: { ...identity, keyVersion: epoch - 1 } });
    expect(bound().slice(1)).toEqual([null, null]);
    await store.record({
      completion: { ...completion, authKind: "program_credential" },
      gate,
      identity,
    });
    expect(bound().slice(1)).toEqual([null, null]);
    await store.record({
      completion,
      gate: { ...gate, grant: { ...grant, accountLinkAllowed: false } },
      identity,
    });
    expect(bound()[2]).toEqual({
      visitorHash: identity.visitorHash,
      accountHash: null,
      keyVersion: epoch,
      accountGeneration: null,
    });
    expect(bound()[0]).toMatchObject({ authState: "unknown", authKind: "unknown" });
    await store.record({
      completion,
      gate,
      identity: { ...identity, accountHash: grant.grantHash },
    });
    expect(bound()[2]).toMatchObject({ accountHash: null, accountGeneration: null });
    await store.record({
      completion,
      gate,
      identity: { ...identity, sessionHash: grant.visitorHash },
    });
    expect(bound()[2]).toMatchObject({ accountHash: null, accountGeneration: null });
  });

  it("closes each pool once and fails subsequent writes and reads closed", async () => {
    const store = makeStore();
    await Promise.all([store.close(), store.close()]);
    expect(end).toHaveBeenCalledTimes(3);
    expect(await store.record({ completion, gate, identity })).toBe("unavailable");
    await expect(
      store.grants.read(grant.grantHash, epoch, new AbortController().signal),
    ).rejects.toThrow("traffic grant unavailable");
    expect(query).not.toHaveBeenCalled();
  });

  it("honors aborts without releasing pending capacity until SQL settles", async () => {
    const store = makeStore();
    const releases: Array<(result: { rows: { value: boolean }[] }) => void> = [];
    query.mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const calls = controllers.map((controller) => store.grants.create(grant, controller.signal));
    for (const controller of controllers) controller.abort();
    expect(await Promise.all(calls)).toEqual([false, false, false, false]);
    const signal = new AbortController().signal;
    await expect(store.grants.read(grant.grantHash, epoch, signal)).rejects.toThrow(
      "traffic grant unavailable",
    );
    expect(query).toHaveBeenCalledTimes(4);
    for (const release of releases) release({ rows: [{ value: true }] });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    result(grant);
    expect(await store.grants.read(grant.grantHash, epoch, signal)).toEqual(grant);
  });

  it("uses conditional grant functions and caps returned results", async () => {
    const store = makeStore();
    const signal = new AbortController().signal;
    result(grant);
    expect(await store.grants.read(grant.grantHash, epoch, signal)).toEqual(grant);
    result(null);
    expect(await store.grants.read(grant.grantHash, epoch, signal)).toBeNull();
    result({ ...grant, grantHash: "e".repeat(64) });
    await expect(store.grants.read(grant.grantHash, epoch, signal)).rejects.toThrow(
      "traffic grant unavailable",
    );
    result(true);
    expect(
      await store.grants.create(
        { ...grant, generation: 1, accountLinkAllowed: false, absoluteExpiresAtMs: now + 200000 },
        signal,
      ),
    ).toBe(true);
    expect(await store.grants.update(1, grant, signal)).toBe(true);
    expect(query.mock.calls.at(-1)?.[0]).toContain("grant_update");
    expect(
      await store.grants.revoke(
        grant.grantHash,
        epoch,
        2,
        [{ hash: grant.visitorHash, keyVersion: epoch }],
        now,
        signal,
      ),
    ).toBe(true);
    expect(query.mock.calls.at(-1)?.[0]).toContain("grant_revoke");
    expect(
      await store.revoke(
        {
          purpose: "account",
          hash: identity.accountHash,
          keyVersion: epoch,
          revokedAtMs: now,
          generation: 1,
        },
        signal,
      ),
    ).toBe("revoked");
    expect(query.mock.calls.at(-1)?.[0]).toContain("account_revoke");
    result("unexpected-value");
    expect(await store.record({ completion, gate, identity })).toBe("unavailable");
    query.mockRejectedValue(new Error("synthetic error"));
    expect(await store.record({ completion, gate, identity })).toBe("unavailable");
  });
});
