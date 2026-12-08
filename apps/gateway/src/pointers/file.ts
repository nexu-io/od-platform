import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import { migrateLegacy, legacyProjection } from "./legacy.ts";
import {
  advancePointer,
  initialPointer,
  PointerConflict,
  readPointer,
  type AuditChange,
  type PointerKey,
  type PointerStore,
  type ReleaseState,
} from "./model.ts";

async function readRaw(root: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(root, "pointer.json"), "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function decode(value: unknown, key: PointerKey) {
  if (value === undefined) return initialPointer(key);
  return isRecord(value) && value.schema === 1
    ? migrateLegacy(value, key)
    : readPointer(value, key);
}

export async function readMotionFilePointer(root: string, app: string) {
  const value = await readRaw(root);
  const environment =
    isRecord(value) && value.schema === 2 && typeof value.environment === "string"
      ? value.environment
      : "legacy";
  return decode(value, { environment, app });
}

export class FilePointerStore implements PointerStore {
  readonly root: string;
  readonly key: PointerKey;

  constructor(root: string, key: PointerKey) {
    this.root = root;
    this.key = key;
  }

  async read() {
    return decode(await readRaw(this.root), this.key);
  }

  async compareAndSwap(expected: number, state: ReleaseState, change: AuditChange) {
    return this.write(expected, (current) => advancePointer(current, expected, state, change));
  }

  async migrate(expected: number, rollback = false) {
    return this.write(expected, (current) => (rollback ? legacyProjection(current) : current));
  }

  private async write<T>(
    expected: number,
    update: (current: Awaited<ReturnType<FilePointerStore["read"]>>) => T,
  ) {
    const lock = join(this.root, ".pointer-lock");
    await mkdir(this.root, { recursive: true });
    try {
      await mkdir(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new PointerConflict();
      throw error;
    }
    try {
      const current = await this.read();
      if (current.generation !== expected) throw new PointerConflict();
      const next = update(current);
      const pending = join(lock, "pointer.json");
      await writeFile(pending, JSON.stringify(next, null, 2) + "\n");
      await rename(pending, join(this.root, "pointer.json"));
      return next;
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
}
