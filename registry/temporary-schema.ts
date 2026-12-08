const kinds = ["patch", "expand", "waiver", "flag"] as const;
const maxLifetimeMs = 45 * 86_400_000;

export interface TemporaryItem {
  id: string;
  kind: (typeof kinds)[number];
  owner: string;
  introducedBy: string;
  introducedOn: string;
  replacedBy?: string;
  files: string[];
  exit: string;
  removeBy: string;
  extensionReason?: string;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${path}: expected an object`);
  return value as Record<string, unknown>;
}

function required(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${path}: expected nonempty text`);
  return value;
}

function date(value: unknown, path: string): string {
  const day = required(value, path);
  const time = Date.parse(day);
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== day
  )
    throw new Error(`${path}: expected a real YYYY-MM-DD UTC date`);
  return day;
}

function fileList(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error(`${path}: expected at least one repository file`);
  const files = value.map((entry: unknown) => {
    const file = required(entry, path);
    if (
      !file.split("/").every((part) => part && part !== "." && part !== "..") ||
      /[\\*?[\]{}]/u.test(file) ||
      [...file].some((character) => character.charCodeAt(0) < 32)
    )
      throw new Error(`${path}: expected an exact repository-relative file: ${file}`);
    return file;
  });
  if (new Set(files).size !== files.length) throw new Error(`${path}: duplicate file`);
  return files;
}

function readItem(value: unknown, index: number): TemporaryItem {
  const path = `temporary.json items[${index}]`;
  const raw = record(value, path);
  const id = required(raw.id, `${path}.id`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id))
    throw new Error(`${path}.id: expected a kebab-case id`);
  const at = `temporary.json ${id}`;
  const kind = kinds.find((name) => name === raw.kind);
  if (!kind) throw new Error(`${at}.kind: expected ${kinds.join(", ")}`);
  const introducedOn = date(raw.introducedOn, `${at}.introducedOn`);
  const removeBy = date(raw.removeBy, `${at}.removeBy`);
  const extensionReason =
    raw.extensionReason === undefined
      ? undefined
      : required(raw.extensionReason, `${at}.extensionReason`);
  if (removeBy <= introducedOn) throw new Error(`${at}.removeBy: must be after introducedOn`);
  if (Date.parse(removeBy) - Date.parse(introducedOn) > maxLifetimeMs && !extensionReason)
    throw new Error(`${at}.removeBy: beyond 45 days without extensionReason`);
  const item = {
    id,
    kind,
    introducedOn,
    removeBy,
    owner: required(raw.owner, `${at}.owner`),
    introducedBy: required(raw.introducedBy, `${at}.introducedBy`),
    files: fileList(raw.files, `${at}.files`),
    exit: required(raw.exit, `${at}.exit`),
    ...(raw.replacedBy !== undefined && {
      replacedBy: required(raw.replacedBy, `${at}.replacedBy`),
    }),
    ...(extensionReason !== undefined && { extensionReason }),
  };
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(item, key)) throw new Error(`${at}: unknown field ${key}`);
  }
  return item;
}

export function readTemporaryRegistry(value: unknown): TemporaryItem[] {
  const raw = record(value, "temporary.json");
  if (!Array.isArray(raw.items) || Object.keys(raw).some((key) => key !== "items"))
    throw new Error("temporary.json: expected an object with an items array");
  const items = raw.items.map(readItem);
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error("temporary.json: duplicate temporary item id");
  return items;
}
