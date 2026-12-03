/**
 * `storage@1`: per-product key-value storage. Products on the same origin share
 * localStorage, sessionStorage and cookies, so they never touch those directly. The host
 * stores every key under `od.<product>.<key>`; a product cannot read another product's keys.
 */
import type { CapabilityDefinition } from "./types.ts";

/** `local` survives restarts (localStorage); `session` lasts for the tab (sessionStorage). */
export type StorageArea = "local" | "session";

export const STORAGE_KEY_PREFIX = "od.";

/** Source of the pattern a product-side storage key must match. */
export const STORAGE_KEY_PATTERN: string = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$";

const STORAGE_KEY = new RegExp(STORAGE_KEY_PATTERN);

export function isStorageKey(key: unknown): key is string {
  return typeof key === "string" && STORAGE_KEY.test(key);
}

/** The key a host actually writes: `storageKey("motion", "drafts.v1")` → `od.motion.drafts.v1`. */
export function storageKey(product: string, key: string): string {
  return `${STORAGE_KEY_PREFIX}${product}.${key}`;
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
