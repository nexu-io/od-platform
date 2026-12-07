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
  try {
    const raw = storage.get(generationKey);
    const stamp = storage.get(legacyLogoutKey) ?? "0";
    if (!raw) return { id: `/${stamp}`, revision: undefined, stamp, legacyStamp: stamp };
    const value: unknown = JSON.parse(raw);
    if (!isPlainObject(value)) return undefined;
    const { revision, before, after } = value;
    if (typeof revision !== "string" || typeof before !== "string" || typeof after !== "string")
      return undefined;
    return {
      revision,
      id: stamp === before || stamp === after ? revision : `${revision}/${stamp}`,
      stamp,
      legacyStamp: value.beforeKnown === false || stamp === before ? null : stamp,
    };
  } catch {
    // fail-open: callers cannot assume an intent generation without readable storage.
    return undefined;
  }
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
  onVisible?: () => void,
) {
  let current: Notice | undefined;
  let legacyLogout: string | null | undefined;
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
    if (message.type === "logout") legacyLogout = message.logoutStamp ?? String(message.at);
    if (message.type === "logout" && message.generation) onChange(message.type, message.generation);
    else onChange(message.type);
  }

  function read() {
    try {
      const raw = storage.get(syncKey);
      return raw ? notice(JSON.parse(raw)) : undefined;
    } catch {
      // fail-open: an unreadable saved notice does not invalidate a peer broadcast.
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
      // fail-open: an unreadable logout marker cannot establish a peer logout.
      return undefined;
    }
  }

  function check() {
    const latest = read();
    accept(latest);
    const stamp = readLegacyLogout();
    if (stamp && stamp !== legacyLogout) {
      legacyLogout = stamp;
      if (latest?.logoutStamp !== stamp) {
        const generation = intentGeneration(storage);
        accept(
          notice({
            type: "logout",
            at: Number(stamp),
            generation: latest?.generation || generation?.revision ? generation?.id : undefined,
          }),
        );
      }
    }
    onReconcile?.();
  }

  function checkVisible() {
    if (document.visibilityState !== "visible") return;
    check();
    onVisible?.();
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
        if (incoming.generation)
          accept(!saved?.generation || incoming.previous === saved.revision ? incoming : saved);
        else accept(saved && saved.at > incoming.at ? saved : incoming);
        onReconcile?.();
      });
    } catch {
      broadcast = undefined;
    }
    document.addEventListener("visibilitychange", checkVisible);
    window.addEventListener("focus", checkVisible);
  }

  return {
    start,
    publish(type: SessionChange) {
      const message: Notice = { type, revision: crypto.randomUUID(), at: Date.now() };
      const previous = read();
      if (previous) message.previous = previous.revision;
      let generation: string | undefined;
      if (type === "logout") {
        const prior = readLegacyLogout();
        const before = prior ?? "0";
        legacyLogout = String(Math.max(message.at, (Number(before) || 0) + 1));
        const rotated = persist(
          generationKey,
          JSON.stringify({
            revision: message.revision,
            before,
            ...(prior === undefined && { beforeKnown: false }),
            after: legacyLogout,
          }),
        );
        const stamped = persist(legacyLogoutKey, legacyLogout);
        if (rotated) generation = message.revision;
        else if (stamped && before !== legacyLogout) generation = intentGeneration(storage)?.id;
      } else {
        generation = intentGeneration(storage)?.id;
      }
      if (generation) message.generation = generation;
      message.logoutStamp = readLegacyLogout() ?? "0";
      persist(syncKey, JSON.stringify(message));
      current = message;
      broadcast?.(message);
    },
  };
}
