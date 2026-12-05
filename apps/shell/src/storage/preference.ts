import type { createPersistence } from "./persistence.ts";

export type ShellStorage = ReturnType<typeof createPersistence>["shell"];

export function readPreference(storage: Pick<ShellStorage, "get"> | undefined, key: string) {
  try {
    return storage?.get(key) ?? null;
  } catch {
    return null;
  }
}
