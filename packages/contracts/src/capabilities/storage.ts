/**
 * `storage@1`: per-product key-value storage. Products on the same origin share
 * localStorage, sessionStorage and cookies, so they never touch those directly. The host
 * stores every key as `storageKey(product, key, schemaVersion)`, e.g. `od.motion.v1.drafts`;
 * a product cannot read another product's keys.
 */
import type { CapabilityDefinition } from "./types.ts";

/** `local` survives restarts (localStorage); `session` lasts for the tab (sessionStorage). */
export type StorageArea = "local" | "session";

/**
 * Start of every key a host writes: keys are `od.<product>.v<schemaVersion>.<key>` (decided,
 * docs/contract.md `storage@1`). The separators inside the key follow the prefix's last
 * character, so this constant is the only place the format's punctuation lives.
 */
export const STORAGE_KEY_PREFIX = "od.";

/** Schema version used when the manifest has no `od.storage.schemaVersion`. */
export const DEFAULT_STORAGE_SCHEMA_VERSION = 1;

/** Source of the pattern a product-side storage key must match. */
export const STORAGE_KEY_PATTERN: string = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$";

const STORAGE_KEY = new RegExp(STORAGE_KEY_PATTERN);

export function isStorageKey(key: unknown): key is string {
  return typeof key === "string" && STORAGE_KEY.test(key);
}

/**
 * The key a host actually writes, the one place its format is defined:
 * `storageKey("motion", "drafts", 2)` → `od.motion.v2.drafts`. `schemaVersion` comes from the
 * manifest's `od.storage.schemaVersion` (see `productBinding`).
 */
export function storageKey(
  product: string,
  key: string,
  schemaVersion: number = DEFAULT_STORAGE_SCHEMA_VERSION,
): string {
  const separator = STORAGE_KEY_PREFIX.slice(-1);
  return `${STORAGE_KEY_PREFIX}${product}${separator}v${schemaVersion}${separator}${key}`;
}

export type StorageV1 = {
  methods: {
    get: { params: { key: string; area?: StorageArea }; result: { value: string | null } };
    /** Fails with `QUOTA_EXCEEDED` when the browser refuses the write. */
    set: { params: { key: string; value: string; area?: StorageArea }; result: null };
    remove: { params: { key: string; area?: StorageArea }; result: null };
  };
  events: Record<string, never>;
};

export const STORAGE_V1: CapabilityDefinition = {
  id: "storage@1",
  methods: ["get", "set", "remove"],
  events: [],
};
