import { shellAssetPrefix } from "./feature-prefix.ts";
import { shellFetch } from "./fetch.ts";

const bulkPath = "/ofrep/v1/evaluate/flags";
const eventsPath = "/__od/features/v1/events";
const pollMs = 2_000;
const retryMs = 5_000;
const leaseMs = 5_000;

type Flag = { value: boolean; reason: "STATIC" | "DISABLED" } | { errorCode: string };

function parse(body: unknown) {
  const flags = (body as { flags?: unknown } | null)?.flags;
  if (!Array.isArray(flags) || flags.length > 512) throw new Error("Invalid flag set");
  const result = new Map<string, Flag>();
  for (const flag of flags as unknown[]) {
    if (!flag || typeof flag !== "object") throw new Error("Invalid flag");
    const { key, value, reason, errorCode } = flag as Record<string, unknown>;
    if (
      typeof key !== "string" ||
      !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(key) ||
      result.has(key)
    )
      throw new Error("Invalid flag key");
    if (typeof errorCode === "string") result.set(key, { errorCode });
    else if ((value === true && reason === "STATIC") || (value === false && reason === "DISABLED"))
      result.set(key, { value, reason });
    else throw new Error("Invalid flag value");
  }
  return result;
}

export function featureTransport(
  product: string,
  changed: () => void,
): {
  start(): void;
  stop(): void;
  read(key: string): Flag | undefined;
} {
  const prefix = shellAssetPrefix();
  let flags = new Map<string, Flag>();
  let etag: string | undefined;
  let expiresAt = 0;
  let failed = false;
  let active = false;
  let source: EventSource | undefined;
  let lastEvent = -Infinity;
  let reconnectAt = 0;
  let tickTimer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  let request: AbortController | undefined;
  let pending = false;

  function clear(isError: boolean) {
    const notify = flags.size > 0 || failed !== isError;
    flags = new Map();
    etag = undefined;
    expiresAt = 0;
    failed = isError;
    clearTimeout(expiryTimer);
    if (notify) changed();
  }

  function closeStream() {
    clearTimeout(eventTimer);
    eventTimer = undefined;
    if (!source) return;
    source.removeEventListener("connected", connected);
    source.removeEventListener("refresh", event);
    source.removeEventListener("heartbeat", event);
    source.removeEventListener("error", disconnected);
    source.close();
    source = undefined;
    lastEvent = -Infinity;
  }

  function disconnected() {
    closeStream();
    reconnectAt = performance.now() + retryMs;
    refresh();
  }

  function connected() {
    lastEvent = performance.now();
  }

  function event() {
    connected();
    if (eventTimer !== undefined) return;
    eventTimer = setTimeout(
      () => {
        eventTimer = undefined;
        refresh();
      },
      Math.floor(Math.random() * 300),
    );
  }

  function connect() {
    if (typeof EventSource === "undefined" || source || performance.now() < reconnectAt) return;
    try {
      source = new EventSource(prefix + eventsPath);
      lastEvent = performance.now();
      source.addEventListener("connected", connected);
      source.addEventListener("refresh", event);
      source.addEventListener("heartbeat", event);
      source.addEventListener("error", disconnected);
    } catch {
      reconnectAt = performance.now() + retryMs;
    }
  }

  function refresh() {
    if (!active) return;
    if (request) {
      pending = true;
      return;
    }
    const controller = new AbortController();
    const startedAt = performance.now();
    const currentEpoch = epoch;
    request = controller;
    function finish(update?: { tag: string; flags?: Map<string, Flag> }) {
      if (request !== controller || !active) return;
      clearTimeout(deadline);
      request = undefined;
      controller.abort();
      if (!update) clear(true);
      else {
        const notify = failed || (update.flags !== undefined && etag !== update.tag);
        if (update.flags) flags = update.flags;
        etag = update.tag;
        failed = false;
        expiresAt = startedAt + leaseMs;
        clearTimeout(expiryTimer);
        expiryTimer = setTimeout(() => clear(true), Math.max(0, expiresAt - performance.now()));
        if (notify) changed();
      }
      if (epoch === currentEpoch && pending) {
        pending = false;
        refresh();
      }
    }
    deadline = setTimeout(() => finish(), pollMs);
    void shellFetch(prefix + bulkPath, {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(etag && { "If-None-Match": etag }) },
      body: JSON.stringify({ context: { product } }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (request !== controller || !active) return;
        if (response.status === 404) return stop();
        const tag = response.headers.get("etag");
        if (
          response.status === 304 &&
          etag &&
          tag &&
          tag.replace(/^W\//u, "") === etag.replace(/^W\//u, "")
        )
          return finish({ tag });
        if (response.status !== 200 || !tag || tag.length > 128) return finish();
        finish({ tag, flags: parse(await response.json()) });
      })
      .catch(() => finish());
  }

  function tick() {
    if (!active) return;
    if (source && performance.now() - lastEvent >= 4_000) disconnected();
    if (!source) {
      if (!request) refresh();
      connect();
    }
    tickTimer = setTimeout(tick, pollMs);
  }

  function stop() {
    active = false;
    epoch++;
    clearTimeout(tickTimer);
    clearTimeout(deadline);
    request?.abort();
    request = undefined;
    pending = false;
    closeStream();
    clear(false);
  }

  function start() {
    const nextEpoch = epoch + 1;
    stop();
    if (epoch !== nextEpoch) return;
    active = true;
    reconnectAt = 0;
    refresh();
    connect();
    tickTimer = setTimeout(tick, pollMs);
  }

  return {
    start,
    stop,
    read(key: string): Flag | undefined {
      if (!active) return;
      if (failed || (etag !== undefined && performance.now() >= expiresAt))
        return { errorCode: "GENERAL" };
      return flags.get(key);
    },
  };
}
