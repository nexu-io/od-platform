import { isPlainObject } from "@opendesignai/contracts";
import { isPrPreviewHost } from "../../../../registry/pr-preview.ts";

import { readDesktopRuntime } from "./runtime-global.ts";

type Descriptor = {
  methods?: unknown;
  events?: unknown;
};

type NativeBridge = {
  info(): Promise<unknown>;
  capabilities(): Promise<unknown>;
  invoke(capability: string, method: string, params?: Record<string, unknown>): Promise<unknown>;
  subscribe(capability: string, event: string, listener: (payload: unknown) => void): () => void;
};

export interface DesktopHost {
  hasMethod(capability: string, method: string): boolean;
  invoke(capability: string, method: string, params?: Record<string, unknown>): Promise<unknown>;
  subscribe(
    capability: string,
    event: string,
    listener: (payload: unknown) => void,
  ): (() => void) | undefined;
}

function isBridge(value: unknown): value is NativeBridge {
  if (!isPlainObject(value)) return false;
  return ["info", "capabilities", "invoke", "subscribe"].every(
    (key) => typeof value[key] === "function",
  );
}

function majorOne(value: unknown) {
  return typeof value === "string" && /^1\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(value);
}

async function bounded<T>(action: () => Promise<T>, timeout: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | number | undefined;
  try {
    return await Promise.race([
      action(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, timeout);
      }),
    ]);
  } catch {
    // fail-open: a native transport failure must not break the cloud shell.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverDesktop(browser: Window): Promise<DesktopHost | undefined> {
  if (browser.parent !== browser) return;
  const origin = browser.location.origin;
  if (URL.canParse(origin) && isPrPreviewHost(new URL(origin))) return;
  const bridge = readDesktopRuntime(browser);
  if (!isBridge(bridge)) return;
  const discovery = await bounded(
    async () => Promise.all([bridge.info(), bridge.capabilities()]),
    1500,
  );
  if (!discovery) return;
  const [info, capabilities] = discovery;
  if (
    !isPlainObject(info) ||
    info.hostKind !== "desktop" ||
    !majorOne(info.contractVersion) ||
    (info.platform !== "darwin" && info.platform !== "win32" && info.platform !== "linux") ||
    (info.activeStudioUrl !== undefined &&
      (typeof info.activeStudioUrl !== "string" ||
        !URL.canParse(info.activeStudioUrl) ||
        new URL(info.activeStudioUrl).origin !== browser.location.origin)) ||
    !Array.isArray(capabilities)
  )
    return;

  const descriptors = new Map<string, Descriptor>();
  for (const item of capabilities) {
    if (
      isPlainObject(item) &&
      typeof item.name === "string" &&
      majorOne(item.version) &&
      item.status === "available"
    )
      descriptors.set(item.name, item);
  }
  if (!descriptors.has("window")) return;
  const supports = (capability: string, key: keyof Descriptor, member: string) => {
    const members = descriptors.get(capability)?.[key];
    return Array.isArray(members) && members.includes(member);
  };
  const hasMethod = (capability: string, method: string) => supports(capability, "methods", method);
  return {
    hasMethod,
    async invoke(capability, method, params) {
      if (!hasMethod(capability, method)) return;
      const result = await bounded(
        () => bridge.invoke(capability, method, params),
        method === "getAll" ? 2_000 : 20_000,
      );
      if (isPlainObject(result) && result.ok === true) return result.data;
    },
    subscribe(capability, event, listener) {
      if (!supports(capability, "events", event)) return;
      try {
        const unsubscribe = bridge.subscribe(capability, event, listener);
        if (typeof unsubscribe === "function") return unsubscribe;
      } catch {
        // fail-open: DOM and platform events remain available.
      }
    },
  };
}

export async function openDesktopPricing(host: DesktopHost, href: string) {
  const result = await host.invoke("window", "openExternal", { url: href });
  return isPlainObject(result) && result.ok === true;
}
