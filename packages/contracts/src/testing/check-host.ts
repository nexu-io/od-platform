import type { HostInvokeResult, UniversalHostBridge } from "../bridge.ts";
import { isJsonSerializable, isPlainObject } from "../json.ts";
import { storageKey, type StorageArea } from "../capabilities/storage.ts";

export interface HostCheckOptions {
  storage?: {
    key: string;
    legacyKey: string;
    schemaVersion?: number;
    area?: StorageArea;
    read(key: string): string | null;
    seed(key: string, value: string): void;
  };
}

export interface HostCheckReport {
  ok: boolean;
  checks: { id: string; status: "pass" | "fail" | "skip"; message: string }[];
}

export async function checkHost(
  bridge: UniversalHostBridge,
  options: HostCheckOptions = {},
): Promise<HostCheckReport> {
  const checks: HostCheckReport["checks"] = [];
  const run = async (id: string, message: string, check: () => boolean | Promise<boolean>) => {
    try {
      checks.push({ id, status: (await check()) ? "pass" : "fail", message });
    } catch {
      checks.push({ id, status: "fail", message: `${message} (bridge or probe threw)` });
    }
  };
  const skip = (id: string, message: string) => checks.push({ id, status: "skip", message });

  let product = "";
  let events = false;
  await run("bridge.metadata", "Host metadata and capability descriptors are JSON", async () => {
    const info = await bridge.info();
    const capabilities = await bridge.capabilities();
    product = info.product;
    events = capabilities.some(
      (cap) => cap.name === "events" && cap.version.startsWith("1.") && cap.status === "available",
    );
    return (
      isJsonSerializable(info) &&
      isJsonSerializable(capabilities) &&
      typeof product === "string" &&
      product.length > 0
    );
  });
  await run("bridge.unsupported", "An unknown capability returns UNSUPPORTED", async () =>
    failed(await bridge.invoke("check-host-unknown@1", "unknown"), "UNSUPPORTED"),
  );

  if (events) {
    const topic = `${product}:check-host`;
    await run("bridge.json", "A call with non-JSON params returns INVALID_PARAMS", async () =>
      failed(
        await bridge.invoke("events@1", "publish", { topic, payload: () => null }),
        "INVALID_PARAMS",
      ),
    );
    await run("bridge.abort", "An already aborted call returns ABORTED", async () =>
      failed(
        await bridge.invoke("events@1", "publish", { topic }, { signal: AbortSignal.abort() }),
        "ABORTED",
      ),
    );
    await run("bridge.timeout", "A call with a zero timeout returns TIMEOUT", async () =>
      failed(await bridge.invoke("events@1", "publish", { topic }, { timeoutMs: 0 }), "TIMEOUT"),
    );
    await run(
      "events.namespace",
      "Own publications reach subscribers and foreign publications are denied",
      async () => {
        let payload: unknown;
        const off = bridge.subscribe("events@1", topic, (value) => {
          payload = value;
        });
        try {
          const own = await bridge.invoke("events@1", "publish", {
            topic,
            payload: { ping: true },
          });
          const foreign = await bridge.invoke("events@1", "publish", { topic: "shell:check-host" });
          return (
            own.ok &&
            isJsonSerializable(own) &&
            isJsonSerializable(payload) &&
            JSON.stringify(payload) === '{"ping":true}' &&
            failed(foreign, "POLICY_DENIED")
          );
        } finally {
          off();
        }
      },
    );
  } else {
    for (const id of ["bridge.json", "bridge.abort", "bridge.timeout", "events.namespace"]) {
      skip(id, "The probe requires available events@1");
    }
  }
  if (options.storage) {
    const { key, legacyKey, schemaVersion, area = "local", read, seed } = options.storage;
    await run(
      "storage.migration",
      "Storage uses its scoped key and migrates a legacy value once",
      async () => {
        const current = storageKey(product, key, schemaVersion);
        const params = { key, area };
        const old = "check-host";
        seed(legacyKey, old);
        const migrated = await bridge.invoke("storage@1", "get", params);
        const copied =
          migrated.ok &&
          isPlainObject(migrated.data) &&
          migrated.data.value === old &&
          read(current) === old &&
          read(legacyKey) === old;
        const removed = await bridge.invoke("storage@1", "remove", params);
        const after = await bridge.invoke("storage@1", "get", params);
        return (
          copied &&
          removed.ok &&
          after.ok &&
          isPlainObject(after.data) &&
          after.data.value === null &&
          read(current) === null
        );
      },
    );
  } else {
    skip("storage.migration", "The probe requires an isolated legacy key and a storage adapter");
  }

  return { ok: checks.every(({ status }) => status !== "fail"), checks };
}

function failed(result: HostInvokeResult, code: string): boolean {
  return result.ok === false && result.error.code === code && isJsonSerializable(result);
}
