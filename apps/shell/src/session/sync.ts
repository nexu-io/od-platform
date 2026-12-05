import { isPlainObject } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = Pick<ReturnType<typeof createPersistence>["shell"], "get" | "set" | "remove">;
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

export function sessionSync(
  storage: Storage,
  onChange: (type: SessionChange) => void,
  onReconcile?: () => void,
) {
  let current: Notice | undefined;
  let legacyLogout: string | null = null;
  let lastLogoutAt = 0;
  let broadcast: ((message: unknown) => void) | undefined;

  function accept(message: Notice | undefined) {
    if (message?.type === "logout") lastLogoutAt = Math.max(lastLogoutAt, message.at);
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

  function readLegacyLogout() {
    try {
      return storage.get(legacyLogoutKey);
    } catch {
      return null;
    }
  }

  function check() {
    accept(read());
    const stamp = readLegacyLogout();
    if (stamp && stamp !== legacyLogout) {
      legacyLogout = stamp;
      accept(notice({ type: "logout", at: Number(stamp) }));
    }
    onReconcile?.();
  }

  function start() {
    current = read();
    legacyLogout = readLegacyLogout();
    try {
      const broadcastChannel = new BroadcastChannel(channelName);
      broadcast = broadcastChannel.postMessage.bind(broadcastChannel);
      broadcastChannel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        const incoming = notice(data);
        if (!incoming) return;
        if (incoming.type === "logout") lastLogoutAt = Math.max(lastLogoutAt, incoming.at);
        const saved = read();
        accept(saved && saved.at > incoming.at ? saved : incoming);
        onReconcile?.();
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
    logoutAt() {
      const saved = read();
      const legacyAt = Number(readLegacyLogout());
      lastLogoutAt = Math.max(
        lastLogoutAt,
        saved?.type === "logout" ? saved.at : 0,
        Number.isFinite(legacyAt) ? legacyAt : 0,
      );
      return lastLogoutAt;
    },
    publish(type: SessionChange) {
      const message = { type, revision: crypto.randomUUID(), at: Date.now() };
      current = message;
      if (type === "logout") lastLogoutAt = Math.max(lastLogoutAt, message.at);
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
