/**
 * A capability id is a name plus a major version, e.g. `session@1` or `atom.exec@1`.
 *
 * Names are lower camel case segments separated by dots, so the desktop host's names
 * (`atom.installComponent`) fit too. A capability never changes incompatibly within a
 * major version; an incompatible redesign ships as a new major next to the old one.
 */
export type CapabilityId = `${string}@${number}`;

/** Source of the pattern every capability id matches; the JSON Schema uses the same string. */
export const CAPABILITY_ID_PATTERN: string =
  "^([a-z][a-zA-Z0-9-]*(?:\\.[a-z][a-zA-Z0-9-]*)*)@([1-9][0-9]{0,8})$";

const CAPABILITY_ID = new RegExp(CAPABILITY_ID_PATTERN);
const VERSION_MAJOR = /^([1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){0,2}$/;

export interface ParsedCapabilityId {
  name: string;
  major: number;
}

export function parseCapabilityId(id: string): ParsedCapabilityId | null {
  const match = CAPABILITY_ID.exec(id);
  if (!match?.[1] || !match[2]) return null;
  return { name: match[1], major: Number(match[2]) };
}

export function isCapabilityId(value: unknown): value is CapabilityId {
  return typeof value === "string" && parseCapabilityId(value) !== null;
}

/**
 * The major version of a host capability descriptor's `version`. Accepts `"1"`, `"1.2"` and
 * `"1.2.3"`; returns null for anything else.
 */
export function versionMajor(version: string): number | null {
  const match = VERSION_MAJOR.exec(version);
  if (!match?.[1]) return null;
  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

/** Builds `name@major` from a descriptor-style name and version; null when either is malformed. */
export function toCapabilityId(name: string, version: string): CapabilityId | null {
  const major = versionMajor(version);
  if (major === null) return null;
  const id = `${name}@${major}` as const;
  return parseCapabilityId(id) ? id : null;
}
