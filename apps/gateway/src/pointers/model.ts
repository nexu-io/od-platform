import { isProductionApp, productionWeights } from "../../../../registry/production-release.ts";
import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  isRecord,
  isReleaseVersion,
  MOTION_PRODUCT,
} from "../../../../registry/motion-delivery.ts";

export interface PointerKey {
  environment: string;
  app: string;
}

type Rule = { kind: "internal" } | { kind: "country"; countries: string[] };

type HostBinding = { fingerprint: string; rolloutId: string; stable: string; candidate: string };

export interface ReleaseState {
  stable: string;
  candidate: string | null;
  emergencyFallback: string;
  rolloutId: string | null;
  weight: number;
  kill: boolean;
  rules: Rule[];
  hostFingerprint: string[];
  gameHost?: HostBinding;
  motionHost?: HostBinding;
  approval: string | null;
}

export interface AuditChange {
  actor: string;
  reason: string;
  at: string;
  source: "release" | "guard";
  symbolWarnings?: string[];
}

interface AuditEntry extends Omit<AuditChange, "source"> {
  source: AuditChange["source"] | "legacy";
  generation: number;
  state: ReleaseState;
  legacyHosts?: string[];
}

export interface Pointer extends PointerKey, ReleaseState {
  schema: 2;
  generation: number;
  audit: AuditEntry[];
}

export type CurrentPointer = Omit<Pointer, "audit">;

export interface PointerStore {
  read(): Promise<Pointer>;
  compareAndSwap(expected: number, state: ReleaseState, change: AuditChange): Promise<Pointer>;
}

export class PointerConflict extends Error {
  constructor() {
    super("Release pointer changed since it was read");
  }
}

const identifier = /^[a-z0-9][a-z0-9-]{0,63}$/;
const rollout = /^[A-Za-z0-9_-]{1,128}$/;

export function checkKey(key: PointerKey) {
  if (
    typeof key.environment !== "string" ||
    typeof key.app !== "string" ||
    !identifier.test(key.environment) ||
    !identifier.test(key.app)
  )
    throw new Error("Invalid pointer environment or app");
}

export function initialPointer(key: PointerKey): Pointer {
  checkKey(key);
  return {
    schema: 2,
    ...key,
    generation: 0,
    stable: "b4",
    candidate: null,
    emergencyFallback: "b4",
    rolloutId: null,
    weight: 0,
    kill: false,
    rules: [],
    hostFingerprint: [],
    approval: null,
    audit: [],
  };
}

function target(value: unknown): value is string {
  return value === "b4" || isReleaseVersion(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function validRule(value: unknown): value is Rule {
  if (!isRecord(value)) return false;
  if (value.kind === "internal") return Object.keys(value).length === 1;
  return (
    value.kind === "country" &&
    Object.keys(value).length === 2 &&
    Array.isArray(value.countries) &&
    value.countries.length > 0 &&
    value.countries.length <= 250 &&
    value.countries.every((code: unknown) => typeof code === "string" && /^[A-Z]{2}$/.test(code))
  );
}

function hostBinding(value: unknown, key: unknown, app: string) {
  if (
    !isRecord(key) ||
    key.environment !== "prod" ||
    key.app !== app ||
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    !isReleaseVersion(value.fingerprint) ||
    typeof value.rolloutId !== "string" ||
    !/^prod-sha256-[0-9a-f]{64}$/.test(value.rolloutId) ||
    !isReleaseVersion(value.stable) ||
    !isReleaseVersion(value.candidate) ||
    value.stable === value.candidate
  )
    throw new Error("Invalid production host binding");
  return {
    fingerprint: value.fingerprint,
    rolloutId: value.rolloutId,
    stable: value.stable,
    candidate: value.candidate,
  };
}

export function readState(value: unknown, inherited = false, identity?: PointerKey): ReleaseState {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          "stable",
          "candidate",
          "emergencyFallback",
          "rolloutId",
          "weight",
          "kill",
          "rules",
          "hostFingerprint",
          "gameHost",
          "motionHost",
          "approval",
          "schema",
          "environment",
          "app",
          "generation",
          "audit",
        ].includes(key),
    ) ||
    !target(value.stable) ||
    !(value.candidate === null || target(value.candidate)) ||
    !target(value.emergencyFallback) ||
    !(
      value.rolloutId === null ||
      (typeof value.rolloutId === "string" && rollout.test(value.rolloutId))
    ) ||
    typeof value.weight !== "number" ||
    !Number.isInteger(value.weight) ||
    value.weight < 0 ||
    value.weight > 100 ||
    typeof value.kill !== "boolean" ||
    !Array.isArray(value.rules) ||
    value.rules.length > 2 ||
    !value.rules.every(validRule) ||
    new Set(value.rules.map((rule) => rule.kind)).size !== value.rules.length ||
    !Array.isArray(value.hostFingerprint) ||
    (!inherited && value.hostFingerprint.length > 128) ||
    !value.hostFingerprint.every(isReleaseVersion) ||
    new Set(value.hostFingerprint).size !== value.hostFingerprint.length ||
    !(value.approval === null || nonempty(value.approval)) ||
    (value.candidate === null &&
      (value.weight !== 0 || value.rules.length !== 0 || value.rolloutId !== null)) ||
    (value.candidate !== null &&
      (value.stable === value.candidate ||
        value.emergencyFallback === value.candidate ||
        value.rolloutId === null))
  )
    throw new Error("Invalid release pointer state");
  return {
    stable: value.stable,
    candidate: value.candidate,
    emergencyFallback: value.emergencyFallback,
    rolloutId: value.rolloutId,
    weight: value.weight,
    kill: value.kill,
    rules: value.rules as Rule[],
    hostFingerprint: value.hostFingerprint as string[],
    ...("gameHost" in value && {
      gameHost: hostBinding(value.gameHost, identity ?? value, GAME_PRODUCT),
    }),
    ...("motionHost" in value && {
      motionHost: hostBinding(value.motionHost, identity ?? value, MOTION_PRODUCT),
    }),
    approval: value.approval,
  };
}

function checkChange(change: unknown): asserts change is AuditEntry {
  if (
    !isRecord(change) ||
    typeof change.actor !== "string" ||
    typeof change.reason !== "string" ||
    typeof change.at !== "string" ||
    !Number.isFinite(Date.parse(change.at)) ||
    typeof change.source !== "string" ||
    !["legacy", "release", "guard"].includes(change.source) ||
    (change.source !== "legacy" && (!nonempty(change.actor) || !nonempty(change.reason))) ||
    (change.symbolWarnings !== undefined &&
      (change.source !== "release" ||
        !Array.isArray(change.symbolWarnings) ||
        change.symbolWarnings.length > 9 ||
        !change.symbolWarnings.every(nonempty)))
  )
    throw new Error("Invalid release pointer audit");
}

function checkTransition(current: ReleaseState, next: ReleaseState, source: AuditEntry["source"]) {
  if (source === "legacy") {
    if (
      !isDeepStrictEqual(next, {
        ...readState(initialPointer({ environment: "legacy", app: "legacy" })),
        stable: next.stable,
        hostFingerprint: next.hostFingerprint,
      })
    )
      throw new Error("Invalid legacy release state");
    return;
  }
  if (source === "guard") {
    if (
      next.weight > current.weight ||
      (current.kill && !next.kill) ||
      (next.weight === current.weight && next.kill === current.kill) ||
      !isDeepStrictEqual(next, { ...current, weight: next.weight, kill: next.kill })
    )
      throw new Error("Release guard may only reduce weight or set kill");
    return;
  }
  if (!next.approval) throw new Error("Release pointer requires an approval reference");
  if (
    [next.stable, next.candidate, next.emergencyFallback].some(
      (version) => version !== null && version !== "b4",
    ) &&
    !next.hostFingerprint.length
  )
    throw new Error("Release pointer requires a host fingerprint");
}

function checkProductionChange(current: ReleaseState, next: ReleaseState) {
  const from = productionWeights.indexOf(current.weight);
  const to = productionWeights.indexOf(next.weight);
  if (
    from < 0 ||
    to < 0 ||
    next.rules.length ||
    !next.candidate ||
    next.stable === "b4" ||
    next.candidate === "b4" ||
    next.emergencyFallback !== next.stable
  )
    throw new Error("Invalid production rollout state");
  if (current.gameHost || current.motionHost || next.gameHost || next.motionHost) {
    if (next.weight !== 100 || current.weight !== 100 || next.kill !== current.kill)
      throw new Error("Host transitions require unchanged full rollout");
    return;
  }
  if (
    current.candidate &&
    (current.rolloutId !== next.rolloutId ||
      !isDeepStrictEqual(current.hostFingerprint, next.hostFingerprint))
  )
    throw new Error("Image changes require a host transition");
  if (next.stable !== current.stable || next.candidate !== current.candidate) {
    if (next.weight !== 0 || (current.weight !== 0 && current.weight !== 100))
      throw new Error("Stage new production graphs at zero after completing or rolling back");
    const active = current.kill || current.weight === 0 ? current.stable : current.candidate;
    if (current.candidate && next.stable !== active)
      throw new Error("Previous graph must be the active production release");
    return;
  }
  if (
    current.kill !== next.kill ||
    (current.kill && next.weight !== 0) ||
    from === to ||
    (next.weight !== 0 && Math.abs(from - to) !== 1)
  )
    throw new Error("Expected one production weight step or rollback to zero");
}

export function readPointer(value: unknown, key: PointerKey): Pointer {
  checkKey(key);
  if (
    !isRecord(value) ||
    value.schema !== 2 ||
    value.environment !== key.environment ||
    value.app !== key.app ||
    !Array.isArray(value.audit) ||
    value.generation !== value.audit.length
  )
    throw new Error("Invalid release pointer identity or generation");
  const state = readState(value, true);
  let previous = readState(initialPointer(key));
  let v2 = false;
  const audit = value.audit.map((entry: unknown, index) => {
    checkChange(entry);
    if (entry.generation !== index + 1 || (v2 && entry.source === "legacy"))
      throw new Error("Invalid release pointer audit sequence");
    v2 ||= entry.source !== "legacy";
    const next = readState(entry.state, entry.source !== "release", key);
    if (entry.source === "legacy") {
      if (
        (entry.legacyHosts !== undefined &&
          (!Array.isArray(entry.legacyHosts) || !entry.legacyHosts.every(isReleaseVersion))) ||
        !isDeepStrictEqual([...new Set(entry.legacyHosts ?? [])].toSorted(), next.hostFingerprint)
      )
        throw new Error("Invalid legacy host audit");
    } else if (entry.legacyHosts !== undefined) throw new Error("Unexpected legacy host audit");
    checkTransition(previous, next, entry.source);
    previous = next;
    return {
      generation: entry.generation,
      source: entry.source,
      at: entry.at,
      actor: entry.actor,
      reason: entry.reason,
      state: next,
      ...(entry.legacyHosts !== undefined && { legacyHosts: entry.legacyHosts }),
      ...(entry.symbolWarnings !== undefined && { symbolWarnings: entry.symbolWarnings }),
    };
  });
  if (!isDeepStrictEqual(state, previous)) throw new Error("Release pointer and audit disagree");
  return { schema: 2, ...key, generation: audit.length, ...state, audit };
}

export function advancePointer(
  current: Pointer,
  expected: number,
  state: ReleaseState,
  change: AuditChange,
): Pointer {
  if (current.generation !== expected) throw new PointerConflict();
  if (change.source !== "release" && change.source !== "guard")
    throw new Error("Invalid release pointer writer");
  checkChange(change);
  const next = readState(state, change.source === "guard", current);
  const previous = readState(current, true);
  checkTransition(previous, next, change.source);
  if (current.environment === "prod" && isProductionApp(current.app) && change.source === "release")
    checkProductionChange(previous, next);
  const generation = current.generation + 1;
  const { gameHost: _, motionHost: _motion, ...base } = current;
  return {
    ...base,
    ...next,
    generation,
    audit: [
      ...current.audit,
      {
        actor: change.actor,
        reason: change.reason,
        at: change.at,
        source: change.source,
        generation,
        state: next,
        ...(change.symbolWarnings !== undefined && { symbolWarnings: change.symbolWarnings }),
      },
    ],
  };
}

export type ReleaseAudience = {
  statisticsConsent: boolean;
  subject: { kind: "account" | "visitor"; id: string };
  internal?: boolean;
  country?: string;
};

export type DocumentAudience = ReleaseAudience | { routingAccount: string };

export function hasCandidate(pointer: ReleaseState) {
  return (
    !pointer.kill && pointer.candidate !== null && (pointer.weight > 0 || pointer.rules.length > 0)
  );
}

export function selectedRelease(pointer: ReleaseState, audience?: ReleaseAudience): string {
  if (pointer.kill) return pointer.emergencyFallback;
  if (!pointer.candidate || !pointer.rolloutId || audience?.statisticsConsent !== true)
    return pointer.stable;
  const { subject } = audience;
  if (
    !subject ||
    (subject.kind !== "account" && subject.kind !== "visitor") ||
    typeof subject.id !== "string" ||
    !subject.id ||
    subject.id.trim() !== subject.id
  )
    return pointer.stable;
  if (
    pointer.rules.some((rule) =>
      rule.kind === "internal"
        ? subject.kind === "account" && audience.internal === true
        : audience.country !== undefined && rule.countries.includes(audience.country),
    )
  )
    return pointer.candidate;
  return inBucket(pointer, subject) ? pointer.candidate : pointer.stable;
}

export function selectedAccountRelease(pointer: ReleaseState, audience?: DocumentAudience) {
  if (pointer.kill) return pointer.emergencyFallback;
  if (!pointer.candidate || !pointer.rolloutId || pointer.rules.length || !pointer.weight)
    return pointer.stable;
  if (pointer.weight === 100) return pointer.candidate;
  if (!audience || !("routingAccount" in audience) || !audience.routingAccount)
    return pointer.stable;
  return inBucket(pointer, { kind: "account", id: audience.routingAccount })
    ? pointer.candidate
    : pointer.stable;
}

function inBucket(pointer: ReleaseState, subject: ReleaseAudience["subject"]) {
  const bucket = createHash("sha256")
    .update(JSON.stringify([pointer.rolloutId, subject.kind, subject.id]))
    .digest()
    .readUInt32BE();
  return bucket < (pointer.weight / 100) * 2 ** 32;
}
