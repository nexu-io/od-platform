import { isPlainObject } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = ReturnType<typeof createPersistence>["shell"];
export type SessionChange = "login" | "logout" | "workspace";
type Notice = { type: SessionChange; revision: string; at: number };
const syncKey = "auth.sync";
const legacyLogoutKey = "auth.logout-sync";
const channelName = "om_onetap_sync";

function notice(value: unknown): Notice | undefined {
  if (!isPlainObject(value)) return;
  const { type, revision, at } = value;
  if (type !== "login" && type !== "logout" && type !== "workspace") return;
  if (typeof at !== "number" || !Number.isFinite(at)) return;
  if (typeof revision !== "string" && type !== "logout") return;
  return { type, revision: typeof revision === "string" ? revision : String(at), at };
}

export function sessionSync(storage: Storage, onChange: (type: SessionChange) => void) {
  let current: Notice | undefined;
  let legacyLogout: string | null = null;
  let broadcast: ((message: unknown) => void) | undefined;

  function accept(message: Notice | undefined) {
    if (!message || (current && (message.revision === current.revision || message.at < current.at)))
      return;
    current = message;
    if (message.type === "logout") legacyLogout = String(message.at);
    onChange(message.type);
  }

  function read() {
    try {
      const raw = storage.get(syncKey);
      return raw ? notice(JSON.parse(raw)) : undefined;
    } catch {
      return undefined;
    }
  }

  function check() {
    accept(read());
    try {
      const stamp = storage.get(legacyLogoutKey);
      if (stamp && stamp !== legacyLogout) {
        legacyLogout = stamp;
        accept(notice({ type: "logout", at: Number(stamp) }));
      }
    } catch {
      return;
    }
  }

  function start() {
    current = read();
    try {
      legacyLogout = storage.get(legacyLogoutKey);
    } catch {
      legacyLogout = null;
    }
    try {
      const broadcastChannel = new BroadcastChannel(channelName);
      broadcast = broadcastChannel.postMessage.bind(broadcastChannel);
      broadcastChannel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        const incoming = notice(data);
        if (!incoming) return;
        const saved = read();
        accept(saved && saved.at > incoming.at ? saved : incoming);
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
      current = message;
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
