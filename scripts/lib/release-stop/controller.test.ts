import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  advancePointer,
  initialPointer,
  PointerConflict,
  readState,
  selectedRelease,
  type PointerStore,
} from "../../../apps/gateway/src/pointers/model.ts";
import { FilePointerStore } from "../../../apps/gateway/src/pointers/file.ts";
import { tempDirectory } from "../temp-directory.ts";
import { releaseGuard } from "./controller.ts";
import { authorizeGuardWriter } from "./guard-permission.ts";
import { redLines, type Incident } from "./engine.ts";
import { prometheusSource, sentrySource } from "./metrics.ts";
import { defaultStopPolicy, type Stage, type Origin } from "./policy.ts";

const key = { environment: "local", app: "fixture" };
const initial = initialPointer(key);
const start = 10_000;
const candidate = "b".repeat(64);
const state = {
  ...readState(initial),
  candidate,
  rolloutId: "rollout",
  weight: 40,
  hostFingerprint: [candidate],
  approval: "test-approval",
};
const release = {
  actor: "operator",
  source: "release" as const,
  reason: "fixture",
  at: new Date(start).toISOString(),
};
const identity = { source: "guard" as const, actor: "guard-fixture", key };

function memory(rules = false) {
  let pointer = advancePointer(
    initial,
    0,
    { ...state, rules: rules ? [{ kind: "internal" }] : [] },
    release,
  );
  const store: PointerStore = {
    async read() {
      return structuredClone(pointer);
    },
    async compareAndSwap(expected, next, change) {
      pointer = advancePointer(pointer, expected, next, change);
      return structuredClone(pointer);
    },
  };
  return store;
}

function envelope(stage: Stage, through: number, origin: Origin, bad: boolean) {
  const total = 100_000;
  return {
    stage,
    through,
    complete: true,
    metrics: Object.fromEntries(
      defaultStopPolicy.metrics
        .filter((metric) => metric.origin === origin)
        .map((metric) => {
          const data =
            metric.kind === "rate"
              ? { total, bad: 0 }
              : { total, edges: [100], counts: [total, 0] };
          return [
            metric.name,
            {
              stable: data,
              candidate: metric.name === "gateway-5xx" && bad ? { total, bad: 3000 } : data,
            },
          ];
        }),
    ),
  };
}

function fixture(
  options: {
    store?: PointerStore;
    mode?: "shadow" | "advise" | "enforce";
    rules?: boolean;
    bad?: boolean;
    evidenceMode?: Stage["mode"];
  } = {},
) {
  const store = options.store ?? memory(options.rules);
  let now = start;
  let redLine: Incident["category"] | undefined;
  let incidentChannel: Incident["channel"] = "probe";
  let disconnected = false;
  let probeUnavailable = false;
  const writer = authorizeGuardWriter(store, identity, () => now);
  const write = vi.spyOn({ reduce: writer.reduce }, "reduce");
  const record = vi.fn<Parameters<typeof releaseGuard>[1]["record"]>().mockResolvedValue(undefined);
  const notify = vi
    .fn<NonNullable<Parameters<typeof releaseGuard>[1]["notify"]>>()
    .mockResolvedValue(undefined);
  const aborter = new AbortController();
  const clock = {
    now: () => now,
    async wait(ms: number) {
      now += ms;
    },
  };
  const readIncidents =
    (channel: Incident["channel"]) =>
    async (stage: Stage): Promise<Incident[]> => {
      if (channel === "probe" && probeUnavailable) throw new Error("offline");
      return redLine && incidentChannel === channel
        ? [{ stage, confirmed: true, channel, category: redLine, at: now }]
        : [];
    };
  const sourceLook = vi.fn<() => void>();
  const ports = {
    readPointer: () => store.read(),
    sources: [
      prometheusSource(async ({ stage, through }) => {
        sourceLook();
        if (disconnected) throw new Error("offline");
        return envelope(stage, through, "prometheus", options.bad ?? false);
      }),
      sentrySource(async ({ stage, through }) => {
        sourceLook();
        return envelope(stage, through, "sentry", options.bad ?? false);
      }),
    ],
    readAlerts: readIncidents("alert"),
    probe: readIncidents("probe"),
    writer: { reduce: write },
    record,
    notify,
    clock,
  };
  const controller = releaseGuard(
    {
      key,
      cohort: "fixture",
      evidenceMode: options.evidenceMode ?? "observed",
      ...(options.mode && { mode: options.mode }),
    },
    ports,
  );
  return {
    store,
    sourceLook,
    write,
    record,
    notify,
    controller,
    ports,
    clock,
    aborter,
    setIncident(category: Incident["category"], channel: Incident["channel"] = "probe") {
      redLine = category;
      incidentChannel = channel;
    },
    disconnect() {
      disconnected = true;
    },
    loseProbes() {
      probeUnavailable = true;
    },
    tick() {
      return controller.tick(aborter.signal);
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("release guard controller", () => {
  it.each(redLines)(
    "enforces %s probe on the next simulated 15s tick without consulting metrics",
    async (category) => {
      const f = fixture({ mode: "enforce" });
      const injectedAt = start + 1;
      let iterations = 0;
      f.ports.clock.wait = async (ms) => {
        iterations++;
        f.advance(ms);
        f.setIncident(category);
        expect(ms).toBe(15_000);
        if (iterations === 2) f.aborter.abort();
      };
      await f.controller.run(f.aborter.signal);
      const pointer = await f.store.read();
      expect(pointer).toMatchObject({ generation: 2, weight: 0, kill: true });
      expect(pointer.audit.at(-1)).toMatchObject({
        source: "guard",
        actor: "guard-fixture",
        reason: `release-guard:${category}`,
      });
      expect(Date.parse(pointer.audit.at(-1)!.at) - injectedAt).toBeLessThanOrEqual(60_000);
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.record).toHaveBeenCalledTimes(2);
      expect(f.sourceLook).toHaveBeenCalledTimes(2);
      expect(
        selectedRelease(pointer, {
          statisticsConsent: true,
          subject: { kind: "account", id: "test" },
          internal: true,
        }),
      ).toBe(pointer.emergencyFallback);
    },
  );

  it("default shadow records the proposed action and never writes; advise also cannot write", async () => {
    for (const mode of [undefined, "advise"] as const) {
      const f = fixture(mode ? { mode } : {});
      f.setIncident("payment-charge", "alert");
      expect(await f.tick()).toMatchObject({
        outcome: mode ? "advised" : "shadow",
        decision: { verdict: "STOP" },
        action: { reduction: { weight: 0, kill: true } },
      });
      expect(f.write).not.toHaveBeenCalled();
      expect((await f.store.read()).generation).toBe(1);
      expect(f.record).toHaveBeenCalledTimes(1);
      expect(f.notify).toHaveBeenCalledTimes(mode === "advise" ? 1 : 0);
    }
  });

  it("enforces statistical zero weight and kills targeted cohorts", async () => {
    for (const rules of [false, true]) {
      const f = fixture({ mode: "enforce", bad: true, rules });
      expect(await f.tick()).toMatchObject({
        outcome: "applied",
        decision: { verdict: "STOP", hard: false },
      });
      expect(await f.store.read()).toMatchObject({ generation: 2, weight: 0, kill: rules });
      expect(await f.tick()).toMatchObject({ outcome: "none", decision: { verdict: "HOLD" } });
      expect(f.write).toHaveBeenCalledTimes(1);
    }
  });

  it("holds and emits alert events on unavailable sources and probes without writing", async () => {
    const f = fixture({ mode: "enforce" });
    f.disconnect();
    f.loseProbes();
    expect(await f.tick()).toMatchObject({
      decision: {
        verdict: "HOLD",
        alerts: expect.arrayContaining(["prometheus:unavailable-or-stale", "probe:unavailable"]),
      },
      outcome: "none",
    });
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(f.write).not.toHaveBeenCalled();
    f.setIncident("data-loss", "alert");
    expect(await f.tick()).toMatchObject({ decision: { verdict: "STOP" }, outcome: "applied" });
  });

  it("alerts on mismatched incident channels and still enforces a valid independent hard event", async () => {
    const f = fixture({ mode: "enforce" });
    f.ports.probe = async (scope) => [
      { stage: scope, category: "bad-graph", channel: "alert", confirmed: true, at: start },
    ];
    expect(await f.tick()).toMatchObject({
      decision: { verdict: "HOLD", alerts: ["probe:unavailable"] },
      outcome: "none",
    });
    f.setIncident("payment-charge", "alert");
    expect(await f.tick()).toMatchObject({
      decision: { verdict: "STOP", alerts: ["probe:unavailable"] },
      outcome: "applied",
    });
  });

  it("holds and records source lag beyond the policy limit", async () => {
    const f = fixture({ mode: "enforce" });
    f.advance(60_001);
    f.ports.sources[0] = prometheusSource(async ({ stage }) =>
      envelope(stage, start, "prometheus", false),
    );
    expect(await f.tick()).toMatchObject({
      outcome: "none",
      decision: { verdict: "HOLD", alerts: ["prometheus:unavailable-or-stale"] },
    });
    expect(f.write).not.toHaveBeenCalled();
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it("does not permit synthetic enforce or missing writer", () => {
    expect(() => fixture({ mode: "enforce", evidenceMode: "synthetic" })).toThrow(
      "Invalid release guard configuration",
    );
    const { ports } = fixture();
    const { writer: _, ...readOnly } = ports;
    expect(() =>
      releaseGuard({ key, cohort: "fixture", mode: "enforce", evidenceMode: "observed" }, readOnly),
    ).toThrow("Invalid release guard configuration");
  });

  it("single-flights concurrent ticks and never rebases a conflicted reduction", async () => {
    const f = fixture({ mode: "enforce" });
    f.setIncident("bad-graph");
    f.write.mockImplementationOnce(async () => {
      const current = await f.store.read();
      await f.store.compareAndSwap(
        current.generation,
        { ...readState(current), weight: 60 },
        release,
      );
      throw new PointerConflict();
    });
    const first = f.tick();
    expect(f.tick()).toBe(first);
    const result = await first;
    expect(result).toMatchObject({
      outcome: "conflict",
      decision: { alerts: expect.arrayContaining(["pointer:conflict"]) },
    });
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(await f.store.read()).toMatchObject({ generation: 2, weight: 60, kill: false });
  });

  it("records an uncertain write and delivery failure, then reconciles a new generation without rebasing", async () => {
    const f = fixture({ mode: "enforce" });
    let original: Stage | undefined;
    f.ports.probe = async (scope) => {
      original ??= scope;
      return [
        { stage: original, category: "bad-graph", confirmed: true, channel: "probe", at: start },
      ];
    };
    f.write.mockRejectedValueOnce(new Error("unavailable"));
    f.notify.mockRejectedValueOnce(new Error("offline"));
    expect(await f.tick()).toMatchObject({
      outcome: "write-unknown",
      decision: {
        alerts: expect.arrayContaining(["pointer:write-unknown", "alert-delivery:unavailable"]),
      },
    });
    expect(await f.store.read()).toMatchObject({ generation: 1, weight: 40 });
    await f.store.compareAndSwap(1, { ...state, weight: 20 }, release);
    f.advance(15_000);
    expect(await f.tick()).toMatchObject({
      generation: 2,
      outcome: "none",
      decision: { verdict: "HOLD" },
    });
    expect(await f.store.read()).toMatchObject({ generation: 2, weight: 20, kill: false });
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each([-60_000, NaN])("bounds the next probe wait after wall clock change %s", async (jump) => {
    const f = fixture();
    f.record.mockImplementationOnce(async () => {
      f.advance(jump);
    });
    f.ports.clock.wait = async (ms) => {
      expect(ms).toBe(15_000);
      f.aborter.abort();
    };
    await f.controller.run(f.aborter.signal);
    expect(f.record).toHaveBeenCalledTimes(1);
  });

  it("bounds a hanging pointer read and still records the outage", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const deadline = new AbortController();
      setTimeout(() => deadline.abort(), ms);
      return deadline.signal;
    });
    try {
      const f = fixture({ mode: "enforce" });
      f.ports.readPointer = async () => new Promise(() => {});
      const pending = f.tick();
      await vi.advanceTimersByTimeAsync(3000);
      expect(await pending).toMatchObject({
        outcome: "none",
        decision: { verdict: "HOLD", alerts: ["pointer:unavailable"] },
      });
      expect(f.record).toHaveBeenCalledTimes(1);
      expect(f.notify).toHaveBeenCalledTimes(1);
      expect(f.write).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it("rejects valid-looking same-generation rewrites and higher-generation audit forks", async () => {
    const f = fixture({ mode: "enforce" });
    await f.tick();
    const fork = advancePointer(initial, 0, { ...state, weight: 20 }, release);
    f.ports.readPointer = async () => fork;
    f.setIncident("bad-graph");
    expect(await f.tick()).toMatchObject({
      outcome: "none",
      decision: { verdict: "HOLD", alerts: ["pointer:unavailable"] },
    });
    const next = advancePointer(fork, 1, { ...state, weight: 10 }, release);
    f.ports.readPointer = async () => next;
    expect(await f.tick()).toMatchObject({
      outcome: "none",
      decision: { verdict: "HOLD", alerts: ["pointer:unavailable"] },
    });
    expect(f.write).not.toHaveBeenCalled();
  });

  it("holds healthy metrics when the probe channel is unavailable, with no write", async () => {
    const f = fixture({ mode: "enforce" });
    f.loseProbes();
    expect(await f.tick()).toMatchObject({
      outcome: "none",
      decision: {
        verdict: "HOLD",
        reason: "incident-channel-unavailable",
        alerts: ["probe:unavailable"],
      },
    });
    expect(f.write).not.toHaveBeenCalled();
  });

  it("does not reuse a stale pointer after observing a new generation", async () => {
    const store = memory();
    const stale = await store.read();
    const f = fixture({ store, mode: "enforce" });
    await f.tick();
    await store.compareAndSwap(1, { ...state, weight: 20 }, release);
    f.advance(15_000);
    await f.tick();
    f.ports.readPointer = async () => stale;
    f.setIncident("bad-graph");
    expect(await f.tick()).toMatchObject({
      outcome: "none",
      decision: { verdict: "HOLD", alerts: ["pointer:unavailable"] },
    });
    expect(f.write).not.toHaveBeenCalled();
  });

  it("never rebases an incident from the previous generation", async () => {
    const f = fixture({ mode: "enforce" });
    let previous: Stage | undefined;
    f.ports.probe = async (scope) => {
      if (!previous) {
        previous = scope;
        return [];
      }
      return [
        { stage: previous, confirmed: true, at: start, channel: "probe", category: "bad-graph" },
      ];
    };
    expect((await f.tick()).decision.verdict).toBe("GO");
    await f.store.compareAndSwap(1, { ...state, weight: 20 }, release);
    f.advance(15_000);
    expect(await f.tick()).toMatchObject({
      decision: { verdict: "HOLD", alerts: ["probe:unavailable"] },
      outcome: "none",
    });
    expect(f.write).not.toHaveBeenCalled();
  });

  it("replays synthetic shadow and advice through the standalone non-writing CLI", async () => {
    using temp = tempDirectory("od-guard-replay-");
    const path = join(temp.path, "fixture.json");
    const pointer = await memory().read();
    const stage: Stage = {
      ...key,
      stable: pointer.stable,
      candidate,
      generation: pointer.generation,
      rolloutId: "rollout",
      cohort: "fixture",
      startedAt: start,
      mode: "synthetic",
    };
    const input = {
      pointer,
      cohort: "fixture",
      looks: [
        {
          now: start,
          incidents: [
            { stage, at: start, confirmed: true, channel: "probe", category: "bad-graph" },
          ],
        },
      ],
    };
    writeFileSync(path, JSON.stringify(input));
    const before = readFileSync(path, "utf8");
    for (const [flag, outcome] of [
      ["--shadow-synthetic", "shadow"],
      ["--advise-synthetic", "advised"],
    ]) {
      const result = spawnSync(process.execPath, ["scripts/replay-release-guard.ts", flag!, path], {
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        evidenceMode: "synthetic",
        outcome,
        action: { reduction: { weight: 0, kill: true } },
      });
    }
    expect(
      spawnSync(process.execPath, ["scripts/replay-release-guard.ts", "--enforce", path]).status,
    ).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(before);
    writeFileSync(
      path,
      JSON.stringify({ ...input, looks: [{ now: start, incidents: [{ channel: "invalid" }] }] }),
    );
    expect(
      spawnSync(process.execPath, ["scripts/replay-release-guard.ts", "--shadow-synthetic", path])
        .status,
    ).toBe(1);
  });

  it("appends the existing atomic audit journal in a local file store", async () => {
    using temp = tempDirectory("od-guard-");
    const store = new FilePointerStore(temp.path, key);
    await store.compareAndSwap(0, state, release);
    const f = fixture({ store, mode: "enforce" });
    f.setIncident("copyright");
    expect(await f.tick()).toMatchObject({ outcome: "applied" });
    const after = await store.read();
    expect(after.audit.map(({ source }) => source)).toEqual(["release", "guard"]);
    expect(after.audit.at(-1)?.state).toEqual(readState(after));
  });
});

describe("guard permission and storage boundaries", () => {
  it("denies wrong store scope, stale generation, no-op and an aborted request before storage mutation", async () => {
    const store = memory();
    const raw = vi.spyOn(store, "compareAndSwap");
    const writer = authorizeGuardWriter(store, identity, () => start);
    const request = {
      key,
      expectedGeneration: 1,
      reduction: { weight: 20, kill: false },
      reason: "release-guard:test",
    };
    const controller = new AbortController();
    await expect(
      writer.reduce({ ...request, expectedGeneration: 0 }, controller.signal),
    ).rejects.toBeInstanceOf(PointerConflict);
    await expect(
      writer.reduce({ ...request, reduction: { weight: 40, kill: false } }, controller.signal),
    ).rejects.toThrow("only allows reductions");
    const read = vi.spyOn(store, "read");
    read.mockResolvedValueOnce(initialPointer({ ...key, environment: "other" }));
    await expect(writer.reduce(request, controller.signal)).rejects.toThrow("denied");
    const snapshot = await store.read();
    read.mockImplementationOnce(async () => {
      controller.abort();
      return snapshot;
    });
    await expect(writer.reduce(request, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(writer.reduce(request, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(raw).not.toHaveBeenCalled();
  });

  it("independently denies weight increase, unkill, source spoof and cross-scope requests", async () => {
    const store = memory();
    const raw = vi.spyOn(store, "compareAndSwap");
    const writer = authorizeGuardWriter(store, identity, () => start);
    const signal = new AbortController().signal;
    const request = {
      key,
      expectedGeneration: 1,
      reduction: { weight: 41, kill: false },
      reason: "release-guard:test",
    };
    await expect(writer.reduce(request, signal)).rejects.toThrow("only allows reductions");
    await expect(
      writer.reduce({ ...request, key: { ...key, environment: "other" } }, signal),
    ).rejects.toThrow("denied");
    const spoof = { ...request, source: "release" };
    await expect(writer.reduce(spoof, signal)).rejects.toThrow("denied");
    expect(raw).not.toHaveBeenCalled();
    await expect(raw(1, { ...state, weight: 41 }, { ...release, source: "guard" })).rejects.toThrow(
      "only reduce",
    );
    await writer.reduce({ ...request, reduction: { weight: 0, kill: true } }, signal);
    const killed = await store.read();
    expect(killed.audit.at(-1)).toMatchObject({ actor: identity.actor, source: "guard" });
    raw.mockClear();
    await expect(
      writer.reduce(
        { ...request, expectedGeneration: 2, reduction: { weight: 0, kill: false } },
        signal,
      ),
    ).rejects.toThrow("only allows reductions");
    expect(raw).not.toHaveBeenCalled();
    await expect(
      raw(2, { ...readState(killed), kill: false }, { ...release, source: "guard" }),
    ).rejects.toThrow("only reduce");
  });
});
