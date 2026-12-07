import {
  STORAGE_KEY_PREFIX,
  type LegacyStorageKey,
  type StorageArea,
} from "@opendesignai/contracts";
import { LEGACY_THEME_KEY, SHELL_LEGACY_KEYS, legacyValue } from "./legacy-preferences.ts";

type Rule = {
  owner: string;
  area: StorageArea;
  target: string;
  source: string;
  prefix: boolean;
};

export function compileLegacyKeys(manifests: ReadonlyMap<string, readonly LegacyStorageKey[]>) {
  const rules = [
    ...ownedRules("shell", SHELL_LEGACY_KEYS),
    ...[...manifests].flatMap(([owner, keys]) => ownedRules(owner, keys)),
  ];
  const conflicts = new Set<Rule>();
  for (const [index, rule] of rules.entries()) {
    for (const other of rules.slice(index + 1)) {
      if (!conflict(rule, other)) continue;
      if (rule.owner !== "shell") conflicts.add(rule);
      if (other.owner !== "shell") conflicts.add(other);
      console.warn(
        `[od-shell] conflicting ${rule.area} legacy storage rules for ${rule.owner} and ${other.owner}`,
      );
    }
  }
  const accepted = rules.filter((rule) => !conflicts.has(rule));
  return (owner: string, key: string, area: StorageArea) => {
    const rule = accepted.find(
      (entry) =>
        entry.owner === owner &&
        entry.area === area &&
        (entry.prefix ? key.startsWith(entry.target) : key === entry.target),
    );
    if (!rule) return undefined;
    const source = rule.prefix ? rule.source + key.slice(rule.target.length) : rule.source;
    return source.startsWith(STORAGE_KEY_PREFIX) ? undefined : legacyValue(owner, source, area);
  };
}

function ownedRules(owner: string, keys: readonly LegacyStorageKey[]): Rule[] {
  return keys.map(({ key, legacy, area = "local" }) => {
    const prefix = key.endsWith("*");
    return {
      owner,
      area,
      target: prefix ? key.slice(0, -1) : key,
      source: prefix ? legacy.slice(0, -1) : legacy,
      prefix,
    };
  });
}

function conflict(a: Rule, b: Rule): boolean {
  if (a.owner === b.owner || a.area !== b.area) return false;
  if (!a.prefix && !b.prefix && a.source === b.source && a.owner === "shell") {
    if (a.source === LEGACY_THEME_KEY) return false;
    if (legacyValue(a.owner, a.source, a.area).readOnly) return false;
  }
  return (
    a.source === b.source ||
    (a.prefix && b.source.startsWith(a.source)) ||
    (b.prefix && a.source.startsWith(b.source))
  );
}
