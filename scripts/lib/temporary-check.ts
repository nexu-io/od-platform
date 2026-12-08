import { basename, matchesGlob } from "node:path/posix";
import { isDeepStrictEqual } from "node:util";
import type { TemporaryItem } from "../../registry/temporary-schema.ts";

export const temporaryRegistry = "registry/temporary.json";
export const lintConfig = ".oxlintrc.json";

interface CheckInput {
  items: TemporaryItem[];
  previous: TemporaryItem[];
  files: Set<string>;
  changed: Set<string>;
  full: boolean;
  today: string;
  overrides: string[];
  read: (file: string) => string;
}

export function overridePatterns(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${lintConfig}: expected an object`);
  if (!("overrides" in value)) return [];
  if (!Array.isArray(value.overrides))
    throw new Error(`${lintConfig}: expected an overrides array`);
  return value.overrides.flatMap((entry: unknown) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("files" in entry) ||
      !Array.isArray(entry.files)
    )
      throw new Error(`${lintConfig}: override missing files array`);
    return entry.files.map((file: unknown) => {
      if (typeof file !== "string" || !file)
        throw new Error(`${lintConfig}: invalid override files pattern`);
      return file;
    });
  });
}

function matchesOverride(file: string, pattern: string): boolean {
  return matchesGlob(pattern.includes("/") ? file : basename(file), pattern);
}

function source(file: string): boolean {
  return (
    /\.(?:[cm]?[jt]sx?|css|sh|ya?ml|html|py|rs|go)$/u.test(file) || basename(file) === "Dockerfile"
  );
}

function checkMarkers(
  input: CheckInput,
  items: Map<string, TemporaryItem>,
  problems: string[],
  affected: Set<string>,
): boolean {
  let applicable = false;
  for (const file of input.full ? input.files : affected) {
    if (!input.files.has(file) || !source(file)) continue;
    const lines = input.read(file).split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
      const match =
        /^\s*(?:\/\/|(?:\{\s*)?\/\*+|\*|#|<!--)\s*@temporary\b(?:\s+([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|\*\/|-->|$))?/u.exec(
          line,
        );
      if (!match) continue;
      applicable = true;
      const id = match[1];
      const item = id ? items.get(id) : undefined;
      if (!item || !item.files.includes(file))
        problems.push(
          `${file}:${index + 1}: unregistered @temporary marker (${id ?? "missing id"})`,
        );
    }
  }
  return applicable;
}

export function checkTemporary(input: CheckInput) {
  const { full, changed, files, items, previous, today, overrides } = input;
  const problems: string[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const before = new Map(previous.map((item) => [item.id, item]));
  let applicable = full || changed.has(temporaryRegistry);
  const affected = new Set(changed);
  for (const item of items) {
    const old = before.get(item.id);
    if (!full && isDeepStrictEqual(item, old) && !item.files.some((file) => changed.has(file)))
      continue;
    applicable = true;
    for (const file of item.files) affected.add(file);
    for (const file of old?.files ?? []) affected.add(file);
    if (item.removeBy <= today)
      problems.push(
        `${temporaryRegistry}: ${item.id} expired on ${item.removeBy}; remove it or obtain an approved extension`,
      );
    if (item.introducedOn > today)
      problems.push(`${temporaryRegistry}: ${item.id} has a future introducedOn`);
    if (old && item.introducedOn !== old.introducedOn)
      problems.push(`${temporaryRegistry}: ${item.id} introducedOn must not change`);
    if (
      old &&
      item.removeBy > old.removeBy &&
      (!item.extensionReason || item.extensionReason.trim() === old.extensionReason?.trim())
    )
      problems.push(`${temporaryRegistry}: ${item.id} extension requires a new extensionReason`);
    for (const file of item.files) {
      if (!files.has(file))
        problems.push(`${temporaryRegistry}: ${item.id} references missing file ${file}`);
    }
  }
  for (const old of previous) {
    if (byId.has(old.id)) continue;
    for (const file of old.files) affected.add(file);
    if (!old.files.some((file) => changed.has(file)))
      problems.push(`${temporaryRegistry}: ${old.id} removed without changing any registered file`);
  }
  const checkOverrides =
    full ||
    changed.has(lintConfig) ||
    [...changed].some(
      (file) => !files.has(file) && overrides.some((pattern) => matchesOverride(file, pattern)),
    );
  if (checkOverrides) {
    applicable = true;
    for (const pattern of overrides) {
      if (![...files].some((file) => matchesOverride(file, pattern)))
        problems.push(
          `${lintConfig}: overrides.files pattern matches no repository file: ${pattern}`,
        );
    }
  }
  const marked = checkMarkers(input, byId, problems, affected);
  return { applicable: applicable || marked || problems.length > 0, problems };
}
