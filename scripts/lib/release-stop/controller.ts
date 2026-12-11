import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import {
  checkKey,
  hasCandidate,
  PointerConflict,
  readPointer as decodePointer,
  type PointerKey,
  type Pointer,
} from "../../../apps/gateway/src/pointers/model.ts";
import type { GuardWriteRequest, GuardWriter } from "./guard-permission.ts";
import { scopedIncident, stopEngine, type Decision, type Incident } from "./engine.ts";
import { withSignal, type MetricSource } from "./metrics.ts";
import { defaultStopPolicy, validPolicy, type Stage, type StopPolicy } from "./policy.ts";

type Mode = "shadow" | "advise" | "enforce";
type IncidentReader = (stage: Stage, signal: AbortSignal) => Promise<readonly Incident[]>;
type Clock = { now(): number; wait(ms: number, signal: AbortSignal): Promise<void> };
type Config = {
  key: PointerKey;
  cohort: string;
  mode?: Mode;
  evidenceMode?: Stage["mode"];
  policy?: StopPolicy;
  statisticalAction?: "zero-weight" | "kill";
};

type GuardEvent = {
  key: PointerKey;
  at: number;
  mode: Mode;
  evidenceMode: Stage["mode"];
  generation?: number;
  stage?: Stage;
  decision: Decision;
  action?: GuardWriteRequest;
  outcome: "none" | "shadow" | "advised" | "applied" | "conflict" | "write-unknown";
};

type Ports = {
  readPointer(signal: AbortSignal): Promise<Pointer>;
  sources: readonly MetricSource[];
  readAlerts: IncidentReader;
  probe: IncidentReader;
  writer?: GuardWriter;
  record(event: GuardEvent, signal: AbortSignal): Promise<void>;
  notify?(event: GuardEvent, signal: AbortSignal): Promise<void>;
  clock?: Clock;
};

const pollMs = 15_000;
const clockDefault: Clock = {
  now: Date.now,
  wait: (ms, signal) => delay(ms, undefined, { signal }),
};

function deadline(signal: AbortSignal, ms: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

async function bounded<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  ms: number,
) {
  const limit = deadline(signal, ms);
  return withSignal(() => fn(limit), limit);
}

function hold(reason: string, alerts: string[] = []): Decision {
  return { verdict: "HOLD", reason, alerts, hard: false, evidence: [] };
}

function stageFor(pointer: Pointer, cohort: string, mode: Stage["mode"]): Stage | undefined {
  if (!hasCandidate(pointer) || !pointer.candidate || !pointer.rolloutId) return undefined;
  return {
    environment: pointer.environment,
    app: pointer.app,
    generation: pointer.generation,
    cohort,
    stable: pointer.stable,
    candidate: pointer.candidate,
    rolloutId: pointer.rolloutId,
    startedAt: Date.parse(pointer.audit.at(-1)?.at ?? ""),
    mode,
  };
}

function proposal(pointer: Pointer, config: Config, decision: Decision): GuardWriteRequest {
  return {
    key: { environment: pointer.environment, app: pointer.app },
    expectedGeneration: pointer.generation,
    reduction: {
      weight: 0,
      kill: decision.hard || pointer.rules.length > 0 || config.statisticalAction === "kill",
    },
    reason: `release-guard:${decision.incident ?? decision.reason}`,
  };
}

export function releaseGuard(config: Config, ports: Ports) {
  const settings = structuredClone(config);
  checkKey(settings.key);
  const mode = settings.mode ?? "shadow";
  const evidenceMode = settings.evidenceMode ?? "synthetic";
  const policy = structuredClone(settings.policy ?? defaultStopPolicy);
  const clock = ports.clock ?? clockDefault;
  const writer = ports.writer;
  if (
    !["shadow", "advise", "enforce"].includes(mode) ||
    !["synthetic", "observed"].includes(evidenceMode) ||
    !/^[a-zA-Z0-9_./:@-]{1,160}$/.test(settings.cohort) ||
    !validPolicy(policy) ||
    (settings.statisticalAction !== undefined &&
      !["zero-weight", "kill"].includes(settings.statisticalAction)) ||
    (mode === "enforce" && (evidenceMode !== "observed" || !writer))
  )
    throw new Error("Invalid release guard configuration");

  let current: Pointer | undefined;
  let engine: ReturnType<typeof stopEngine> | undefined;
  let flight: Promise<GuardEvent> | undefined;
  let running = false;

  async function report(event: GuardEvent, signal: AbortSignal) {
    try {
      await bounded((limit) => ports.record(structuredClone(event), limit), signal, 1000);
    } catch {
      event.decision.alerts.push("audit:unavailable");
    }
    const notify = ports.notify;
    if (
      mode !== "shadow" &&
      notify &&
      (event.decision.verdict === "STOP" || event.decision.alerts.length)
    ) {
      try {
        await bounded((limit) => notify(structuredClone(event), limit), signal, 1000);
      } catch {
        event.decision.alerts.push("alert-delivery:unavailable");
      }
    }
    return event;
  }

  async function tick(signal: AbortSignal): Promise<GuardEvent> {
    const event: GuardEvent = {
      key: structuredClone(settings.key),
      at: clock.now(),
      mode,
      evidenceMode,
      decision: hold("pointer-unavailable", ["pointer:unavailable"]),
      outcome: "none",
    };
    let pointer: Pointer;
    try {
      pointer = decodePointer(
        await bounded((limit) => ports.readPointer(limit), signal, 3000),
        settings.key,
      );
      if (
        current &&
        (pointer.generation < current.generation ||
          (pointer.generation === current.generation && !isDeepStrictEqual(pointer, current)) ||
          !isDeepStrictEqual(pointer.audit.slice(0, current.audit.length), current.audit))
      )
        throw new Error("Guard pointer scope or revision mismatch");
      if (pointer.generation !== current?.generation) engine = undefined;
      current = structuredClone(pointer);
    } catch {
      return report(event, signal);
    }

    event.generation = pointer.generation;
    const stage = stageFor(pointer, settings.cohort, evidenceMode);
    if (!stage) {
      event.decision = hold("no-active-candidate");
      return report(event, signal);
    }
    if (
      !Number.isSafeInteger(stage.startedAt) ||
      stage.startedAt < 0 ||
      stage.startedAt > clock.now()
    ) {
      event.decision = hold("invalid-stage-start", ["pointer:invalid-stage"]);
      return report(event, signal);
    }
    event.stage = structuredClone(stage);
    engine ??= stopEngine(stage, policy);
    const incidentResults = await Promise.allSettled([
      bounded((limit) => ports.readAlerts(structuredClone(stage), limit), signal, 3000),
      bounded((limit) => ports.probe(structuredClone(stage), limit), signal, 3000),
    ]);
    const incidents: Incident[] = [];
    const alarms: string[] = [];
    for (const [index, response] of incidentResults.entries()) {
      const channel = index === 0 ? "alert" : "probe";
      if (response.status === "fulfilled" && Array.isArray(response.value)) {
        const valid = response.value.filter(
          (incident) =>
            scopedIncident(incident, stage, clock.now()) && incident.channel === channel,
        );
        incidents.push(...valid);
        if (valid.length === response.value.length) continue;
      }
      alarms.push(index === 0 ? "incident-alerts:unavailable" : "probe:unavailable");
    }
    event.decision = await engine.poll(
      () => clock.now(),
      ports.sources,
      deadline(signal, 5000),
      incidents,
    );
    event.decision.alerts.push(...alarms);
    if (alarms.length && event.decision.verdict === "GO") {
      event.decision.verdict = "HOLD";
      event.decision.reason = "incident-channel-unavailable";
    }

    if (event.decision.verdict === "STOP") {
      event.action = proposal(pointer, settings, event.decision);
      event.outcome = mode === "shadow" ? "shadow" : "advised";
      if (mode === "enforce" && writer) {
        try {
          const action = event.action;
          await bounded((limit) => writer.reduce(action, limit), signal, 5000);
          event.outcome = "applied";
        } catch (error) {
          event.outcome = error instanceof PointerConflict ? "conflict" : "write-unknown";
          event.decision.alerts.push(`pointer:${event.outcome}`);
        }
      }
    }
    return report(event, signal);
  }

  function singleFlight(signal: AbortSignal) {
    flight ??= tick(signal).finally(() => {
      flight = undefined;
    });
    return flight;
  }

  return {
    tick: singleFlight,
    async run(signal: AbortSignal) {
      if (running) throw new Error("Release guard already running");
      running = true;
      try {
        while (!signal.aborted) {
          const start = clock.now();
          await singleFlight(signal);
          if (signal.aborted) break;
          try {
            const elapsed = clock.now() - start;
            const waitMs = Number.isFinite(elapsed)
              ? Math.max(0, pollMs - Math.max(0, elapsed))
              : pollMs;
            await clock.wait(waitMs, signal);
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
      } finally {
        running = false;
      }
    },
  };
}
