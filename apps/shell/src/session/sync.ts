import { isPlainObject } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];
export type SessionChange = "login" | "logout" | "workspace";
const syncKey = "auth.sync";
const legacyLogoutKey = "auth.logout-sync";
const channelName = "om_onetap_sync";

export function sessionSync(storage: Storage, onChange: (type: SessionChange) => void) {
  let current: unknown;
  let legacyLogout: string | null = null;
  let broadcast: ((message: unknown) => void) | undefined;

  function accept(message: unknown) {
    if (!isPlainObject(message)) return;
    const { type, revision, at } = message;
    if (type !== "login" && type !== "logout" && type !== "workspace") return;
    const id = typeof revision === "string" ? revision : at;
    if ((typeof id !== "string" && !Number.isFinite(id)) || id === current) return;
    current = id;
    if (type === "logout" && typeof at === "number") legacyLogout = String(at);
    onChange(type);
  }

  function read() {
    try {
      const raw = storage.get(syncKey);
      return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
      return null;
    }
  }

  function check() {
    const before = current;
    accept(read());
    if (before !== current) return;
    try {
      const stamp = storage.get(legacyLogoutKey);
      if (stamp && stamp !== legacyLogout) {
        legacyLogout = stamp;
        accept({ type: "logout", at: Number(stamp) });
      }
    } catch {
      return;
    }
  }

  function start() {
    const stored = read();
    if (isPlainObject(stored)) current = stored.revision;
    try {
      legacyLogout = storage.get(legacyLogoutKey);
    } catch {
      legacyLogout = null;
    }
    try {
      const broadcastChannel = new BroadcastChannel(channelName);
      broadcast = broadcastChannel.postMessage.bind(broadcastChannel);
      broadcastChannel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        const latest = read();
        accept(isPlainObject(data) && typeof data.revision === "string" ? (latest ?? data) : data);
      });
    } catch {
      broadcast = undefined;
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
  }

  return {
    start,
    publish(type: SessionChange) {
      const message = { type, revision: crypto.randomUUID(), at: Date.now() };
      current = message.revision;
      try {
        storage.set(syncKey, JSON.stringify(message));
        if (type === "logout") {
          legacyLogout = String(message.at);
          storage.set(legacyLogoutKey, legacyLogout);
        }
      } catch {
        // fail-open: BroadcastChannel sync continues when storage is unavailable.
      }
      broadcast?.(message);
    },
  };
}
