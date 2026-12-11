import type { Hook, Provider } from "@openfeature/web-sdk";
import type { ShellSdk } from "./index.ts";
import { featureTransport } from "./feature-transport.ts";

export type FeatureContext = Readonly<Record<string, string | number | boolean>>;
export type FeatureEvaluation = {
  product: string;
  nodeId: string;
  value: boolean;
  reason: string;
  errorCode?: string;
  observedAt: string;
};
export type FeatureClientOptions = {
  context?: FeatureContext;
  report?: (event: FeatureEvaluation) => void;
};
export interface FeatureClient {
  getBoolean(nodeId: string): boolean;
  getContext(): FeatureContext;
  setContext(context: FeatureContext): Promise<void>;
  subscribe(listener: () => void): () => void;
  dispose(): Promise<void>;
}

let nextDomain = 0;
const prefix = `od-shell-sdk-${Math.random().toString(36).slice(2)}-`;
const freeDomains: string[] = [];
const noop = () => {};

async function mountFeatures(
  product: string,
  options: FeatureClientOptions,
  sdk?: ShellSdk,
): Promise<FeatureClient> {
  const { ErrorCode, NOOP_PROVIDER, OpenFeature, TypeMismatchError } =
    await import("@openfeature/web-sdk");
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(product)) throw new Error("Invalid feature namespace");
  // Replace domain slots with isolated API instances once open-feature/js-sdk#1373 ships.
  const domain = freeDomains.pop() ?? `${prefix}${++nextDomain}`;
  const listeners = new Set<() => void>();
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let context = { ...options.context };
  function changed() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        console.warn("[od-shell-sdk] Feature listener failed");
      }
    }
  }
  const transport = featureTransport(product, changed);
  const mismatch = () => {
    throw new TypeMismatchError("Only boolean flags are supported");
  };
  const provider: Provider = {
    metadata: { name: "od-ofrep" },
    runsOn: "client",
    resolveBooleanEvaluation(key) {
      const flag = transport.read(key);
      if (!flag) return { value: false, reason: "DISABLED" };
      if ("errorCode" in flag)
        return { value: false, errorCode: ErrorCode.GENERAL, reason: "ERROR" };
      return flag;
    },
    resolveStringEvaluation: mismatch,
    resolveNumberEvaluation: mismatch,
    resolveObjectEvaluation: mismatch,
  };
  try {
    await OpenFeature.setProviderAndWait(domain, provider, { ...context, product });
  } catch (error) {
    await OpenFeature.setProviderAndWait(domain, NOOP_PROVIDER, {});
    freeDomains.push(domain);
    throw error;
  }
  const client = OpenFeature.getClient(domain);
  const hook: Hook = {
    finally(hookContext, details) {
      if (disposed) return;
      try {
        options.report?.({
          product,
          nodeId: hookContext.flagKey,
          value: details.value === true,
          reason: details.reason ?? "ERROR",
          ...(details.errorCode && { errorCode: details.errorCode }),
          observedAt: new Date().toISOString(),
        });
      } catch {
        console.warn("[od-shell-sdk] Feature observation failed");
      }
    },
  };
  client.addHooks(hook);

  let sessionAllowed = true;
  function restart() {
    if (disposed) return;
    if (sessionAllowed && typeof document !== "undefined" && document.visibilityState === "visible")
      transport.start();
    else transport.stop();
  }
  let unsubscribe = noop;
  if (sdk)
    unsubscribe = sdk.session.on("accountChanged", (account) => {
      sessionAllowed = account?.state === "signed-in";
      restart();
    });
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", restart);
  restart();
  return {
    getBoolean(nodeId) {
      if (
        disposed ||
        nodeId.length > 128 ||
        !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(nodeId)
      )
        return false;
      return client.getBooleanValue(nodeId, false);
    },
    getContext: () => ({ ...context }),
    async setContext(next) {
      if (disposed) return;
      transport.stop();
      if (disposed) return;
      context = { ...next };
      await OpenFeature.setContext(domain, { ...context, product });
      if (!disposed) restart();
    },
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      listeners.clear();
      transport.stop();
      context = {};
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", restart);
      unsubscribe();
      client.clearHooks();
      disposal = OpenFeature.setProviderAndWait(domain, NOOP_PROVIDER, {}).then(() => {
        freeDomains.push(domain);
      });
      return disposal;
    },
  };
}

/** Creates a mount-owned feature client bound to the product reported by its bridge. */
export async function createProductFeatures(
  sdk: ShellSdk,
  options: FeatureClientOptions = {},
): Promise<FeatureClient> {
  const { product } = await sdk.bridge.info();
  return mountFeatures(product, options, sdk);
}

/** Creates a shell-owned feature client, separate from all mounted products. */
export function createShellFeatures(options: FeatureClientOptions = {}): Promise<FeatureClient> {
  return mountFeatures("shell", options);
}
