import { type StorageArea } from "@opendesignai/contracts";
import { afterEach, vi } from "vitest";
import { createPersistence } from "../storage/persistence.ts";

export function createMemoryStorage(options?: { dualWrite?: boolean; failOn?: Set<string> }) {
  const stores: Record<StorageArea, Map<string, string>> = {
    local: new Map(),
    session: new Map(),
  };
  const persistence = createPersistence({
    dualWrite: options?.dualWrite ?? true,
    open(area: StorageArea) {
      const map = stores[area];
      return {
        getItem: (key) => {
          if (options?.failOn?.has(`get:${area}`))
            throw new DOMException("Storage disabled", "SecurityError");
          return map.get(key) ?? null;
        },
        setItem: (key, value) => {
          if (options?.failOn?.has(`set:${area}`))
            throw new DOMException("Quota exceeded", "QuotaExceededError");
          map.set(key, value);
        },
        removeItem: (key) => {
          if (options?.failOn?.has(`remove:${area}`))
            throw new DOMException("Storage disabled", "SecurityError");
          map.delete(key);
        },
      };
    },
  });
  return { stores, storage: persistence.shell };
}

export function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function signedInPayload(overrides: Record<string, unknown> = {}) {
  return {
    authenticated: true,
    authMode: "oidc",
    upgradeHandoffEnabled: true,
    user: { id: "user-1", appUserId: "app-user-1", displayName: "Alice" },
    activeWorkspace: { id: "personal", name: "Personal", role: "owner" },
    workspaces: [
      { id: "personal", name: "Personal", role: "owner" },
      { id: "studio", name: "Studio", role: "editor" },
    ],
    ...overrides,
  };
}

export function stubLocation(initial = "/alpha/explore") {
  const assigned: string[] = [];
  window.history.replaceState(null, "", initial);
  const assign = vi.fn<Location["assign"]>((url) => {
    assigned.push(String(url));
  });
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  return { assigned, assign };
}

export function setupBroadcastBus() {
  const channels = new Set<EventTarget>();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      private target = new EventTarget();
      constructor() {
        channels.add(this.target);
      }
      addEventListener = (type: string, listener: EventListenerOrEventListenerObject) =>
        this.target.addEventListener(type, listener);
      postMessage = (data: unknown) => {
        for (const peer of channels) {
          if (peer !== this.target) {
            peer.dispatchEvent(new MessageEvent("message", { data }));
          }
        }
      };
    },
  );
  return {
    sendRaw(data: unknown) {
      for (const peer of channels) peer.dispatchEvent(new MessageEvent("message", { data }));
    },
  };
}

export function autoLoadIframes(onLoad?: (src: string) => void) {
  const originalAppendChild = document.body.appendChild.bind(document.body);
  const iframes: string[] = [];
  vi.spyOn(document.body, "appendChild").mockImplementation(((node: Node) => {
    if (node instanceof HTMLIFrameElement) {
      node.srcdoc = "<title>Silent sign-in</title>";
      iframes.push(node.src);
      onLoad?.(node.src);
      queueMicrotask(() => node.dispatchEvent(new Event("load")));
    }
    return originalAppendChild(node);
  }) as typeof document.body.appendChild);
  return iframes;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as Window & { google?: unknown }).google;
  document.cookie = "od_attr=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});
