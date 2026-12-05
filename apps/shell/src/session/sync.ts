import { isPlainObject } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

type Storage = Pick<ReturnType<typeof createPersistence>["shell"], "get" | "set" | "remove">;
export type SessionChange = "login" | "logout" | "workspace";
type Notice = {
  type: SessionChange;
  revision: string;
  at: number;
  generation?: string;
  logoutStamp?: string;
  previous?: string;
};
const syncKey = "auth.sync";
const legacyLogoutKey = "auth.logout-sync";
const generationKey = "auth.intent-generation";
const channelName = "om_onetap_sync";

export function intentGeneration(storage: Storage) {
  const raw = storage.get(generationKey);
  const legacy = storage.get(legacyLogoutKey) ?? "0";
  if (!raw) return `/${legacy}`;
  const value: unknown = JSON.parse(raw);
  if (
    !isPlainObject(value) ||
    typeof value.revision !== "string" ||
    typeof value.before !== "string" ||
    typeof value.after !== "string"
  )
    throw new Error("Invalid logout generation");
  const { revision, before, after } = value;
  return legacy === before || legacy === after ? revision : `${revision}/${legacy}`;
}

function notice(value: unknown): Notice | undefined {
  if (!isPlainObject(value)) return;
  const { type, revision, at } = value;
  if (type !== "login" && type !== "logout" && type !== "workspace") return;
  if (typeof at !== "number" || !Number.isFinite(at)) return;
  if (typeof revision !== "string" && type !== "logout") return;
  return {
    type,
    revision: typeof revision === "string" ? revision : String(at),
    at,
    ...(typeof value.previous === "string" && { previous: value.previous }),
    ...(typeof value.logoutStamp === "string" && { logoutStamp: value.logoutStamp }),
    ...(typeof value.generation === "string" && { generation: value.generation }),
  };
}

export function sessionSync(
  storage: Storage,
  onChange: (type: SessionChange, generation?: string) => void,
  onReconcile?: () => void,
) {
  let current: Notice | undefined;
  let legacyLogout: string | null = null;
  let broadcast: ((message: unknown) => void) | undefined;

  function accept(message: Notice | undefined) {
    if (
      !message ||
      (current &&
        (message.revision === current.revision ||
          current.previous === message.revision ||
          (!message.generation && message.at < current.at)))
    )
      return;
    current = message;
    if (message.type === "logout") legacyLogout = String(message.at);
    if (message.type === "logout" && message.generation) onChange(message.type, message.generation);
    else onChange(message.type);
  }

  function read() {
    try {
      const raw = storage.get(syncKey);
      return raw ? notice(JSON.parse(raw)) : undefined;
    } catch {
      return undefined;
    }
  }

  function persist(key: string, value: string) {
    try {
      storage.set(key, value);
      return true;
    } catch {
      return false;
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
    const latest = read();
    accept(latest);
    const stamp = readLegacyLogout();
    if (stamp && stamp !== legacyLogout) {
      legacyLogout = stamp;
      if (latest?.logoutStamp !== stamp) accept(notice({ type: "logout", at: Number(stamp) }));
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
        const saved = read();
        if (incoming.generation && saved?.generation)
          accept(incoming.previous === saved.revision ? incoming : saved);
        else accept(saved && saved.at > incoming.at ? saved : incoming);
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
    publish(type: SessionChange) {
      const message: Notice = { type, revision: crypto.randomUUID(), at: Date.now() };
      const previous = read();
      if (previous) message.previous = previous.revision;
      let durable = true;
      if (type === "logout") {
        const before = readLegacyLogout() ?? "0";
        legacyLogout = String(message.at);
        const rotated = persist(
          generationKey,
          JSON.stringify({
            revision: message.revision,
            before,
            after: legacyLogout,
          }),
        );
        const stamped = persist(legacyLogoutKey, legacyLogout);
        durable = rotated || (stamped && before !== legacyLogout);
      }
      try {
        if (durable) message.generation = intentGeneration(storage);
        message.logoutStamp = readLegacyLogout() ?? "0";
        storage.set(syncKey, JSON.stringify(message));
      } catch {
        delete message.generation;
      }
      current = message;
      broadcast?.(message);
    },
  };
}
