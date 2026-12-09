import { createHash } from "node:crypto";
import { isRecord } from "../../registry/motion-delivery.ts";

type Work = { id: string; version: string };
export type VerifiedIdentity = {
  accountId: string;
  organizations: readonly string[];
  work?: Work;
};

type Scope = {
  accounts: readonly string[];
  organizations?: readonly string[];
  works?: readonly Work[];
  deniedAccounts?: readonly string[];
  deniedOrganizations?: readonly string[];
  deniedWorks?: readonly Work[];
  rolloutId: string;
  percentage: number;
};

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function ids(value: unknown): value is string[] {
  return Array.isArray(value) && [...value].every(identifier);
}

function work(value: unknown): value is Work {
  return (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "id") &&
    Object.hasOwn(value, "version") &&
    identifier(value.id) &&
    identifier(value.version)
  );
}

function works(value: unknown): value is Work[] {
  return Array.isArray(value) && [...value].every(work);
}

const scopeFields = new Set([
  "accounts",
  "organizations",
  "works",
  "deniedAccounts",
  "deniedOrganizations",
  "deniedWorks",
  "rolloutId",
  "percentage",
]);

function scope(value: unknown): value is Scope {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => scopeFields.has(key)) &&
    ids(value.accounts) &&
    (value.organizations === undefined || ids(value.organizations)) &&
    (value.deniedAccounts === undefined || ids(value.deniedAccounts)) &&
    (value.deniedOrganizations === undefined || ids(value.deniedOrganizations)) &&
    (value.works === undefined || works(value.works)) &&
    (value.deniedWorks === undefined || works(value.deniedWorks)) &&
    identifier(value.rolloutId) &&
    typeof value.percentage === "number" &&
    Number.isInteger(value.percentage) &&
    value.percentage >= 0 &&
    value.percentage <= 100
  );
}

export function readFeatureScopes(value: unknown, plane: "workbench" | "runtime") {
  if (!isRecord(value)) throw new Error("Invalid feature scopes");
  const rules = new Map<string, Scope>();
  for (const [key, rule] of Object.entries(value)) {
    if (
      !scope(rule) ||
      (plane === "runtime"
        ? !rule.works
        : rule.works !== undefined || rule.deniedWorks !== undefined)
    )
      throw new Error("Invalid feature scope");
    rules.set(key, rule);
  }
  return rules;
}

export function permitsFeatureScope(
  key: string,
  rule: Scope,
  identity: VerifiedIdentity | undefined,
) {
  if (
    !isRecord(identity) ||
    !Object.hasOwn(identity, "accountId") ||
    !Object.hasOwn(identity, "organizations") ||
    !identifier(identity.accountId) ||
    !ids(identity.organizations) ||
    !rule.accounts.includes(identity.accountId) ||
    rule.deniedAccounts?.includes(identity.accountId) ||
    identity.organizations.some((id) => rule.deniedOrganizations?.includes(id)) ||
    (rule.organizations !== undefined &&
      !identity.organizations.some((id) => rule.organizations!.includes(id)))
  )
    return false;
  if (rule.works !== undefined || rule.deniedWorks !== undefined) {
    const target = identity.work;
    if (!rule.works || !Object.hasOwn(identity, "work") || !work(target)) return false;
    const matches = ({ id, version }: Work) => id === target.id && version === target.version;
    if (!rule.works.some(matches) || rule.deniedWorks?.some(matches)) return false;
  }
  const hash = createHash("sha256")
    .update(JSON.stringify([key, rule.rolloutId, identity.accountId]))
    .digest();
  return (hash.readUInt32BE() / 2 ** 32) * 100 < rule.percentage;
}
