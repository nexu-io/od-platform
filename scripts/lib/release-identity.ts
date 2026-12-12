const hour = 3_600_000;
const day = 24 * hour;
const thresholds = [
  [0, "expired"],
  [day, "24h"],
  [2 * day, "48h"],
  [7 * day, "7d"],
  [30 * day, "30d"],
] as const;

const scopeFields = [
  "bindingRef",
  "versionRef",
  "issuer",
  "purpose",
  "repo",
  "workflow",
  "job",
  "env",
  "resource",
  "audience",
  "consumer",
] as const;
const labels = [...scopeFields, "owner", "backupOwner", "state", "evidenceRef"] as const;
const dates = ["issuedAt", "expiresAt", "rotateBy", "lastUsedAt", "checkedAt"] as const;
const keys = [...labels, ...dates, "actions"] as const;

type Scope = Record<(typeof scopeFields)[number], string> & { actions: string[] };
export type Identity = Record<(typeof labels | typeof dates)[number], string | null> & {
  actions: string[] | null;
};

function timestamp(value: string | null) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19)
    ? ms
    : NaN;
}

function identifier(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,199}$/.test(value);
}

function actions(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(identifier) &&
    new Set(value).size === value.length
  );
}

function isIdentity(value: unknown): value is Identity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Identity;
  return (
    Object.keys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key)) &&
    labels.every((key) => row[key] === null || identifier(row[key])) &&
    dates.every(
      (key) =>
        row[key] === null || (typeof row[key] === "string" && Number.isFinite(timestamp(row[key]))),
    ) &&
    (row.actions === null || actions(row.actions))
  );
}

function identityKey(row: Identity) {
  return JSON.stringify([row.bindingRef, row.versionRef, row.env, row.consumer]);
}

export function readLedger(input: unknown): Identity[] {
  if (
    input &&
    typeof input === "object" &&
    Object.keys(input).length === 2 &&
    "schema" in input &&
    input.schema === "release-identity.v1" &&
    "entries" in input &&
    Array.isArray(input.entries) &&
    input.entries.length &&
    input.entries.every(isIdentity) &&
    new Set(input.entries.map(identityKey)).size === input.entries.length
  ) {
    return input.entries;
  }
  throw new Error("Invalid or duplicate release identity metadata");
}

export function judgeIdentity(
  row: Identity,
  expected: Scope,
  now: number,
  operationEnd: number,
  sent: ReadonlySet<string> = new Set(),
) {
  if (!isIdentity(row)) throw new Error("Invalid release identity metadata");
  const missing = keys.filter((key) => row[key] === null);
  const reasons: string[] = [];
  if (missing.some((key) => key !== "lastUsedAt")) reasons.push("incomplete");
  if (row.state !== "active") reasons.push("inactive");
  if (row.owner === row.backupOwner) reasons.push("ownership");
  if (
    row.repo !== "nexu-io/od-platform" ||
    scopeFields.some((key) => !identifier(expected[key]) || row[key] !== expected[key]) ||
    !actions(expected.actions) ||
    row.actions?.length !== expected.actions.length ||
    !row.actions.every((action) => expected.actions.includes(action))
  )
    reasons.push("scope");

  const issued = timestamp(row.issuedAt);
  const checked = timestamp(row.checkedAt);
  const expires = timestamp(row.expiresAt);
  const rotate = timestamp(row.rotateBy);
  const lastUsed = timestamp(row.lastUsedAt);
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(operationEnd) || operationEnd <= now)
    reasons.push("window");
  if (
    !(issued <= checked && checked <= now && now - checked <= day) ||
    (row.lastUsedAt !== null && !(issued <= lastUsed && lastUsed <= checked))
  )
    reasons.push("evidence");
  const deadline = Math.min(...[expires, rotate].filter(Number.isFinite));
  if (deadline <= now) reasons.push("expired");
  else if (deadline <= operationEnd) reasons.push("coverage");

  const lifetime = deadline - issued;
  const threshold = thresholds.find(
    ([duration]) =>
      deadline - now <= duration &&
      (duration === 0 || row.issuedAt === null || lifetime > duration),
  )?.[1];
  const key = JSON.stringify([identityKey(row), deadline, threshold]);
  const reminder =
    threshold && row.state !== "revoked" && !sent.has(key) ? { key, threshold } : null;
  return { allowed: reasons.length === 0, reasons, missing, reminder };
}
