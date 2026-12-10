import {
  MOTION_PRODUCT,
  isRecord,
  isReleaseVersion,
} from "../../../../registry/motion-delivery.ts";
import { initialPointer, readPointer, readState, type Pointer, type PointerKey } from "./model.ts";

function legacyTarget(value: unknown): value is string | null {
  return value === null || isReleaseVersion(value);
}

export function migrateLegacy(value: unknown, key: PointerKey): Pointer {
  if (
    key.app !== MOTION_PRODUCT ||
    !isRecord(value) ||
    value.schema !== 1 ||
    !legacyTarget(value.active) ||
    !Array.isArray(value.audit)
  )
    throw new Error("Invalid legacy release pointer");
  const initial = initialPointer(key);
  let active: string | null = null;
  const audit = value.audit.map((entry: unknown, index) => {
    if (
      !isRecord(entry) ||
      entry.from !== active ||
      !legacyTarget(entry.to) ||
      (entry.hosts !== undefined &&
        (!Array.isArray(entry.hosts) || !entry.hosts.every(isReleaseVersion)))
    )
      throw new Error("Invalid legacy release audit");
    active = entry.to;
    return {
      generation: index + 1,
      actor: entry.actor,
      reason: entry.reason,
      at: entry.at,
      source: "legacy",
      ...(entry.hosts !== undefined && { legacyHosts: entry.hosts }),
      state: {
        ...readState(initial),
        stable: active ?? "b4",
        hostFingerprint: [...new Set((entry.hosts ?? []) as string[])].toSorted(),
      },
    };
  });
  if (active !== value.active) throw new Error("Legacy release pointer and audit disagree");
  return readPointer({ ...initial, ...audit.at(-1)?.state, generation: audit.length, audit }, key);
}

export function legacyProjection(pointer: Pointer) {
  if (pointer.audit.some(({ source }) => source !== "legacy"))
    throw new Error(
      "Cannot roll back migration after a v2 write; use a new generation to roll back the release",
    );
  let active: string | null = null;
  const audit = pointer.audit.map(({ state, actor, reason, at, legacyHosts }) => {
    const from = active;
    active = state.stable === "b4" ? null : state.stable;
    return {
      from,
      to: active,
      actor,
      reason,
      at,
      ...(legacyHosts !== undefined && { hosts: legacyHosts }),
    };
  });
  return { schema: 1, active, audit };
}
