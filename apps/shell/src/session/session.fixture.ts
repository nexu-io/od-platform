import { createHostBridge, type PendingIntent } from "@opendesignai/contracts";
import { afterEach, vi } from "vitest";
import { chromeProvider } from "../bridge/chrome.ts";
import { SHELL_LEGACY_KEYS } from "../storage/legacy-preferences.ts";
import { createPersistence, type StorageBackend } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { sessionProvider } from "./provider.ts";
import { createSession } from "./session.ts";

const product = "/product-service";
export const auth = "/browser-auth";
const home = "/alpha/explore";
export const intent: PendingIntent = {
  action: "create_project",
  returnTo: "/motion/explore",
  data: { prompt: "Previous user's prompt", homeDraftSnapshot: '{"prompt":"Previous draft"}' },
};

export function memoryStore(): StorageBackend {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

export function persistence(local = memoryStore(), tab = memoryStore()) {
  return createPersistence({
    open: (area) => (area === "local" ? local : tab),
    legacyKeys: new Map([["shell", SHELL_LEGACY_KEYS]]),
  }).shell;
}

export function setup({
  storage = persistence(),
  href = home,
  track,
  desktop,
}: {
  storage?: ReturnType<typeof persistence>;
  href?: string;
  track?: Parameters<typeof createSession>[0]["track"];
  desktop?: Parameters<typeof createSession>[0]["desktop"];
} = {}) {
  const tracking = createTracking(product, storage);
  const session = createSession({
    desktop,
    product,
    auth,
    pricing: undefined,
    locale: "en",
    storage,
    tracking,
    trackingProduct: () => "fixture",
    track: track ?? ((event) => tracking.track("fixture", event)),
    href: () => href,
    accountChanged() {},
  });
  const { bridge } = createHostBridge({
    info: { hostKind: "test", shellVersion: "0.0.0", specVersion: "1", product: "fixture" },
    providers: [
      sessionProvider(session),
      chromeProvider({
        navigate() {},
        back() {},
        setTitle() {},
        setLeaveGuard() {},
        requestSignIn: session.requestSignIn,
      }),
    ],
  });
  return { bridge, session, tracking };
}

export function stubService() {
  type Account = {
    authenticated: true;
    user: { id: string; appUserId?: string };
    authMode?: string;
    upgradeHandoffEnabled?: boolean;
  };
  let account: Account | null | undefined = {
    authenticated: true,
    user: { id: "user-a", appUserId: "app-a" },
  };
  const batches: unknown[] = [];
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname === `${product}/account/summary`) {
      if (account === undefined) return Response.json({}, { status: 503 });
      return account ? Response.json(account) : Response.json({}, { status: 401 });
    }
    if (url.pathname === `${auth}/logout` && init?.method === "POST") {
      account = null;
      return Response.json({ ok: true });
    }
    if (url.pathname === `${product}/tracking`) {
      if (typeof init?.body === "string") {
        batches.push(JSON.parse(init.body));
        return Response.json({ accepted: true });
      }
      return Response.json({ enabled: true, posthogEnabled: true, allowlistEnabled: false });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  return {
    batches,
    request,
    setAccount(value: Account | null | undefined) {
      account = value;
    },
  };
}

export function stubBroadcast() {
  const channels = new Set<EventTarget>();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      private target = new EventTarget();
      constructor() {
        channels.add(this.target);
      }
      addEventListener = this.target.addEventListener.bind(this.target);
      postMessage(data: unknown) {
        for (const peer of channels)
          if (peer !== this.target) peer.dispatchEvent(new MessageEvent("message", { data }));
      }
    },
  );
  return (data: unknown) => {
    for (const peer of channels) peer.dispatchEvent(new MessageEvent("message", { data }));
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

export const example = { action: "open", returnTo: "/alpha/list" };
export const noTrack = async () => {};

export function stubSilentPage() {
  vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(function (
    this: HTMLIFrameElement,
  ) {
    this.srcdoc = "<title>Silent sign-in</title>";
  });
}
