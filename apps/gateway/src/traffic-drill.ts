import { Pool } from "pg";
import {
  IDENTITY_EPOCH_MS,
  identityKeyVersion,
  type Grant,
  type GrantStore,
  type SyntheticGate,
} from "../../../registry/visitor-consent.ts";
interface CanonicalCompletion {
  env: "test";
  service: "od-gateway";
  eventKind: "completion";
  requestId: string;
  eventTimeMs: number;
  hostGroup: "apps";
  routeGroup: "document" | "api";
  routeNamespace: string;
  routeId: string;
  expectedRouteId: string | null;
  routeMatched: boolean;
  status: number | null;
  outcome: string;
  errorOrigin: string;
  clientType: string;
  authState: string;
  authKind: string;
  keyVersion: number;
}
interface RestrictedIdentity {
  visitorHash: string;
  accountHash: string | null;
  sessionHash: string | null;
  keyVersion: number;
  accountGeneration: number | null;
}
interface RestrictedRecord {
  completion: CanonicalCompletion;
  gate: SyntheticGate;
  identity: RestrictedIdentity | null;
}
export type TrafficDrillResult =
  | "accepted"
  | "duplicate"
  | "conflict"
  | "unknown"
  | "expired"
  | "revoked"
  | "unavailable";
export interface TrafficDrillSettings {
  writer: string;
  grant: string;
  authority: string;
  ca: string;
}

const hash = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const routes = new Set([
  "shell.document",
  "proxy.auth",
  "proxy.api",
  "proxy.legacy",
  "proxy.api_fallback",
  "unmatched",
]);
const results = new Set<TrafficDrillResult>([
  "accepted",
  "duplicate",
  "conflict",
  "unknown",
  "expired",
  "revoked",
  "unavailable",
]);
function validGrant(g: Grant) {
  return (
    hash(g.grantHash) &&
    hash(g.visitorHash) &&
    g.grantHash !== g.visitorHash &&
    positive(g.generation) &&
    positive(g.grantKeyVersion) &&
    positive(g.keyVersion) &&
    positive(g.issuedAtMs) &&
    g.grantKeyVersion === identityKeyVersion(g.issuedAtMs) &&
    positive(g.absoluteExpiresAtMs) &&
    g.absoluteExpiresAtMs > g.issuedAtMs &&
    g.absoluteExpiresAtMs <= g.issuedAtMs + IDENTITY_EPOCH_MS &&
    positive(g.expiresAtMs) &&
    g.expiresAtMs > g.issuedAtMs &&
    g.expiresAtMs <= g.absoluteExpiresAtMs &&
    typeof g.accountLinkAllowed === "boolean"
  );
}
function grantPayload(g: Grant) {
  return {
    grantHash: g.grantHash,
    grantKeyVersion: g.grantKeyVersion,
    generation: g.generation,
    visitorHash: g.visitorHash,
    keyVersion: g.keyVersion,
    issuedAtMs: g.issuedAtMs,
    absoluteExpiresAtMs: g.absoluteExpiresAtMs,
    expiresAtMs: g.expiresAtMs,
    accountLinkAllowed: g.accountLinkAllowed,
  };
}
function canonical(c: CanonicalCompletion) {
  if (
    c.env !== "test" ||
    c.service !== "od-gateway" ||
    c.eventKind !== "completion" ||
    c.hostGroup !== "apps" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(c.requestId) ||
    !positive(c.eventTimeMs) ||
    !["document", "api"].includes(c.routeGroup) ||
    !["shell", "motion_web", "auth", "motion_api"].includes(c.routeNamespace) ||
    !routes.has(c.routeId) ||
    (c.expectedRouteId !== null &&
      (!routes.has(c.expectedRouteId) || c.expectedRouteId === "unmatched")) ||
    typeof c.routeMatched !== "boolean" ||
    c.routeMatched !== (c.routeId !== "unmatched") ||
    (c.status !== null && (!Number.isInteger(c.status) || c.status < 100 || c.status > 599)) ||
    !["completed", "aborted", "stream_error"].includes(c.outcome) ||
    !["none", "gateway", "upstream", "unknown"].includes(c.errorOrigin) ||
    ![
      "browser_likely",
      "known_bot",
      "monitor",
      "mcp",
      "cli",
      "skill",
      "api_other",
      "unknown",
    ].includes(c.clientType) ||
    !["authenticated", "anonymous", "unknown"].includes(c.authState) ||
    !["browser_session", "program_credential", "unknown"].includes(c.authKind) ||
    c.keyVersion !== identityKeyVersion(c.eventTimeMs)
  )
    return;
  const {
    env,
    service,
    eventKind,
    requestId,
    eventTimeMs,
    hostGroup,
    routeGroup,
    routeNamespace,
    routeId,
    expectedRouteId,
    routeMatched,
    status,
    outcome,
    errorOrigin,
    clientType,
    authState,
    authKind,
    keyVersion,
  } = c;
  return {
    env,
    service,
    eventKind,
    requestId,
    eventTimeMs,
    hostGroup,
    routeGroup,
    routeNamespace,
    routeId,
    expectedRouteId,
    routeMatched,
    status,
    outcome,
    errorOrigin,
    clientType,
    authState,
    authKind,
    keyVersion,
  };
}

function queryRole(settings: TrafficDrillSettings, role: "writer" | "grant" | "authority") {
  const pool = new Pool({
    host: "od-traffic-drill-db.od-test.svc.cluster.local",
    database: "traffic_drill",
    port: 5432,
    user: `od_${role}`,
    password: settings[role],
    ssl: { ca: settings.ca, rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 200,
    query_timeout: 200,
    statement_timeout: 150,
    lock_timeout: 100,
  });
  pool.on("error", () =>
    console.warn("od-platform gateway: restricted drill connection unavailable"),
  );
  let pending = 0;
  let closing: Promise<void> | undefined;
  async function call<T>(
    sql: string,
    values: unknown[],
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    if (closing || pending >= 4 || signal?.aborted) return;
    pending++;
    const query = pool
      .query<{ value: T }>(sql, values)
      .then(
        ({ rows }) => ({ value: rows[0]?.value }),
        () => ({ unavailable: true as const }),
      )
      .then((result) => ("value" in result ? result.value : undefined))
      .finally(() => pending--);
    if (!signal) return query;
    return new Promise((resolve) => {
      const abort = () => resolve(undefined);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void query.then((value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      });
    });
  }
  return { call, close: () => (closing ??= Promise.resolve().then(() => pool.end())) };
}

export function createTrafficDrillStore(settings: TrafficDrillSettings) {
  const writer = queryRole(settings, "writer");
  const grants = queryRole(settings, "grant");
  const authority = queryRole(settings, "authority");
  return {
    async close() {
      await Promise.allSettled([writer.close(), grants.close(), authority.close()]);
    },
    grants: {
      async create(g: Grant, signal: AbortSignal) {
        return (
          validGrant(g) &&
          (await grants.call<boolean>(
            "select drill.grant_create($1::jsonb) as value",
            [JSON.stringify(grantPayload(g))],
            signal,
          )) === true
        );
      },
      async read(grantHash: string, version: number, signal: AbortSignal) {
        if (!hash(grantHash) || !positive(version)) throw new Error("traffic grant unavailable");
        const g = await grants.call<Grant | null>(
          "select drill.grant_read($1,$2) as value",
          [grantHash, version],
          signal,
        );
        if (g === null) return null;
        if (!g || !validGrant(g) || g.grantHash !== grantHash || g.grantKeyVersion !== version)
          throw new Error("traffic grant unavailable");
        return grantPayload(g);
      },
      async update(expected: number, g: Grant, signal: AbortSignal) {
        return (
          positive(expected) &&
          validGrant(g) &&
          (await grants.call<boolean>(
            "select drill.grant_update($1,$2::jsonb) as value",
            [expected, JSON.stringify(grantPayload(g))],
            signal,
          )) === true
        );
      },
      async revoke(
        grantHash: string,
        version: number,
        expected: number,
        visitorVersions: ReadonlyArray<{ hash: string; keyVersion: number }>,
        revokedAtMs: number,
        signal: AbortSignal,
      ) {
        if (
          !hash(grantHash) ||
          !positive(version) ||
          !positive(expected) ||
          !positive(revokedAtMs) ||
          visitorVersions.length < 1 ||
          visitorVersions.length > 2 ||
          !visitorVersions.every((v) => hash(v.hash) && positive(v.keyVersion))
        )
          return false;
        return (
          (await grants.call<boolean>(
            "select drill.grant_revoke($1,$2,$3,$4::jsonb,$5) as value",
            [
              grantHash,
              version,
              expected,
              JSON.stringify(
                visitorVersions.map((v) => ({ hash: v.hash, keyVersion: v.keyVersion })),
              ),
              revokedAtMs,
            ],
            signal,
          )) === true
        );
      },
    } satisfies GrantStore,
    async record(record: RestrictedRecord): Promise<TrafficDrillResult> {
      if (record.gate.trustedSynthetic !== true) return "unavailable";
      const c = canonical(record.completion);
      if (!c) return "unavailable";
      const g = record.gate.grant;
      const i = record.identity;
      const usable =
        g &&
        validGrant(g) &&
        g.keyVersion === c.keyVersion &&
        g.expiresAtMs > Date.now() &&
        g.issuedAtMs <= c.eventTimeMs &&
        i &&
        i.keyVersion === c.keyVersion &&
        i.visitorHash === g.visitorHash &&
        c.clientType === "browser_likely" &&
        c.authKind !== "program_credential";
      const account =
        usable &&
        g.accountLinkAllowed &&
        c.authState === "authenticated" &&
        c.authKind === "browser_session" &&
        i.accountHash &&
        hash(i.accountHash) &&
        i.sessionHash &&
        hash(i.sessionHash) &&
        i.accountHash !== g.grantHash &&
        i.accountHash !== g.visitorHash &&
        i.sessionHash !== g.grantHash &&
        i.sessionHash !== g.visitorHash &&
        i.sessionHash !== i.accountHash &&
        i.accountGeneration &&
        positive(i.accountGeneration);
      const identity = usable
        ? {
            visitorHash: g.visitorHash,
            accountHash: account ? i.accountHash : null,
            keyVersion: c.keyVersion,
            accountGeneration: account ? i.accountGeneration : null,
          }
        : null;
      if (!account) {
        c.authState = "unknown";
        c.authKind = "unknown";
      }
      const value = await writer.call<TrafficDrillResult>(
        "select drill.record_fact($1::jsonb,$2::jsonb,$3::jsonb) as value",
        [
          JSON.stringify(c),
          usable
            ? JSON.stringify({
                grantHash: g.grantHash,
                grantKeyVersion: g.grantKeyVersion,
                generation: g.generation,
              })
            : null,
          identity ? JSON.stringify(identity) : null,
        ],
      );
      return value && results.has(value) ? value : "unavailable";
    },
    async revoke(
      target: {
        purpose: "account";
        hash: string;
        keyVersion: number;
        revokedAtMs: number;
        generation: number;
      },
      signal: AbortSignal,
    ): Promise<"revoked" | "unavailable"> {
      if (
        target.purpose !== "account" ||
        !hash(target.hash) ||
        !positive(target.keyVersion) ||
        !positive(target.revokedAtMs) ||
        !positive(target.generation)
      )
        return "unavailable";
      const result = await authority.call<boolean>(
        "select drill.account_revoke($1,$2,$3,$4) as value",
        [target.keyVersion, target.hash, target.revokedAtMs, target.generation],
        signal,
      );
      return result === true ? "revoked" : "unavailable";
    },
  };
}
