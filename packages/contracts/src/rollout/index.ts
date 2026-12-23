export const units = ["operation", "workspace"] as const;
export type Unit = (typeof units)[number];
export type Ids = { group: string | null | undefined; list: string | null | undefined };
export type Rule = {
  rolloutId: string;
  stopped: boolean;
  include: readonly string[];
  exclude: readonly string[];
  percentage: 0 | 20 | 50 | 100;
  endsAt: number;
};
export type Parsed =
  | { revision: string | null; state: "invalid" }
  | { revision: string; state: "missing" }
  | { revision: string; state: "valid"; value: Rule };
export type Reason =
  | "rule_missing"
  | "rule_invalid"
  | "stopped"
  | "ended"
  | "excluded"
  | "included"
  | "full"
  | "no_unit"
  | "bucket"
  | "not_in_bucket";
export type Decision = { variant: "new" | "old"; reason: Reason; revision: string | null };
export type Policy =
  | { unit: "operation" }
  | { unit: Exclude<Unit, "operation">; isListId: (id: string) => boolean };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exact(value: Record<string, unknown>, fields: string[]) {
  return (
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key))
  );
}

function list(value: unknown, policy: Policy): string[] | null {
  if (!Array.isArray(value) || value.length > 50) return null;
  const result: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || !id.trim()) return null;
    if (policy.unit === "operation" ? !/^[a-f0-9]{32}$/.test(id) : !policy.isListId(id))
      return null;
    result.push(id);
  }
  return result;
}

function deadline(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19))
    return NaN;
  return time;
}

export function parseSettings(input: unknown, flowId: string, policy: Policy): Parsed {
  if (
    !record(input) ||
    !exact(input, ["schemaVersion", "revision", "rules"]) ||
    input.schemaVersion !== 1 ||
    typeof input.revision !== "string" ||
    !/^(0|[1-9]\d*)$/.test(input.revision) ||
    !record(input.rules)
  ) {
    return { state: "invalid", revision: null };
  }
  const { revision, rules } = input;
  if (!units.includes(policy.unit)) return { state: "invalid", revision };
  if (!Object.hasOwn(rules, flowId)) return { state: "missing", revision };
  const raw = rules[flowId];
  const invalid: Parsed = { state: "invalid", revision };
  if (
    !record(raw) ||
    !exact(raw, ["rolloutId", "stopped", "include", "exclude", "percentage", "endsAt"])
  )
    return invalid;
  const { rolloutId, stopped, percentage } = raw;
  const endsAt = deadline(raw.endsAt);
  const include = list(raw.include, policy);
  const exclude = list(raw.exclude, policy);
  if (
    typeof rolloutId !== "string" ||
    !rolloutId.trim() ||
    typeof stopped !== "boolean" ||
    !include ||
    !exclude ||
    !Number.isFinite(endsAt) ||
    (percentage !== 0 &&
      percentage !== 20 &&
      percentage !== 100 &&
      !(percentage === 50 && policy.unit === "workspace"))
  )
    return invalid;
  return {
    state: "valid",
    revision,
    value: { rolloutId, stopped, include, exclude, percentage, endsAt },
  };
}

export async function decide(
  rule: Parsed,
  flowId: string,
  unit: Unit,
  ids: Ids,
  now: number,
): Promise<Decision> {
  const result = (variant: Decision["variant"], reason: Reason): Decision => ({
    variant,
    reason,
    revision: rule.revision,
  });
  if (rule.state !== "valid")
    return result("old", rule.state === "missing" ? "rule_missing" : "rule_invalid");
  if (!units.includes(unit)) return result("old", "rule_invalid");
  const r = rule.value;
  if (r.stopped) return result("old", "stopped");
  if (!Number.isFinite(now)) return result("old", "rule_invalid");
  if (now >= r.endsAt) return result("old", "ended");
  if (ids.list && r.exclude.includes(ids.list)) return result("old", "excluded");
  if (ids.list && r.include.includes(ids.list)) return result("new", "included");
  if (r.percentage === 100) return result("new", "full");
  if (!ids.group) return result("old", "no_unit");
  const input = JSON.stringify([flowId, r.rolloutId, unit, ids.group]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bucket = (new DataView(hash).getUint32(0, false) / 2 ** 32) * 100;
  return bucket < r.percentage ? result("new", "bucket") : result("old", "not_in_bucket");
}
export { rolloutVectors } from "./vectors.ts";
