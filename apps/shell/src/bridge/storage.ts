import { hostErr, hostOk, isStorageKey, provideCapability } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type ProductStorage = ReturnType<ReturnType<typeof createPersistence>["forProduct"]>;

export function storageProvider(storage: ProductStorage) {
  return provideCapability("storage@1", {
    get: (params) => access(params, (key, area) => ({ value: storage.get(key, area) })),
    set: (params, { signal }) => {
      if (typeof params.value !== "string")
        return hostErr("INVALID_PARAMS", "value must be a string");
      const value = params.value;
      return access(params, async (key, area) => {
        await storage.set(key, value, area, signal);
        return null;
      });
    },
    remove: (params, { signal }) =>
      access(params, async (key, area) => {
        await storage.remove(key, area, signal);
        return null;
      }),
  });
}

async function access<T>(
  { key, area = "local" }: { key: unknown; area?: unknown },
  operation: (key: string, area: "local" | "session") => T | Promise<T>,
) {
  if (!isStorageKey(key)) return hostErr("INVALID_PARAMS", "invalid storage key");
  if (area !== "local" && area !== "session")
    return hostErr("INVALID_PARAMS", "invalid storage area");
  return storageResult(() => operation(key, area));
}

export async function storageResult<T>(operation: () => T | Promise<T>) {
  try {
    return hostOk(await operation());
  } catch (error) {
    if (error instanceof DOMException && error.name === "QuotaExceededError") {
      return hostErr("QUOTA_EXCEEDED", "browser storage quota exceeded");
    }
    return hostErr("INTERNAL_ERROR", "browser storage operation failed");
  }
}
