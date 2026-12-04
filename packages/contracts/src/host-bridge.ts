/**
 * Builds a `UniversalHostBridge` from capability handlers, enforcing the bridge rules in one
 * place: `invoke` never throws, unknown capabilities and methods return `UNSUPPORTED`,
 * only JSON crosses the boundary, and subscriber errors never reach the emitter.
 *
 * The shell creates one bridge per mounted product, bound to that product's name.
 */
import {
  hostErr,
  isHostInvokeResult,
  type HostCapabilityDescriptor,
  type HostCapabilityStatus,
  type HostInfo,
  type HostInvokeResult,
  type UniversalHostBridge,
} from "./bridge.ts";
import {
  capabilityDefinition,
  type CapabilityRegistry,
  type KnownCapabilityId,
} from "./capabilities/catalog.ts";
import type { CapabilitySpec } from "./capabilities/types.ts";
import { parseCapabilityId, versionMajor, type CapabilityId } from "./capability-id.ts";
import { cloneJson, isJsonSerializable, isPlainObject } from "./json.ts";

export interface HostHandlerContext {
  /** The product this bridge is bound to. */
  product: string;
  /** Delivers an event to the product's subscribers; returns how many callbacks ran. */
  emit(capability: CapabilityId, event: string, payload: unknown): number;
}

export type CapabilityHandler = (
  params: Record<string, unknown>,
  host: HostHandlerContext,
) => HostInvokeResult | Promise<HostInvokeResult>;

export interface HostCapabilityProvider {
  id: CapabilityId;
  /** Descriptor version; defaults to `<major>.0.0`. Its major must match `id`. */
  version?: string;
  status?: HostCapabilityStatus;
  reason?: string;
  methods: Readonly<Record<string, CapabilityHandler>>;
  events?: readonly string[];
  /** Accepts subscriptions to events not listed in `events` (dynamic topics, as in `events@1`). */
  acceptEvent?: (event: string) => boolean;
}

/** One call a product made, as reported to `onCall`. */
export type BridgeCall =
  | { kind: "info" }
  | { kind: "capabilities" }
  | {
      kind: "invoke";
      capability: string;
      method: string;
      params: unknown;
      result: HostInvokeResult;
    }
  | { kind: "subscribe"; capability: string; event: string; accepted: boolean };

export interface HostBridgeOptions {
  info: HostInfo;
  providers: readonly HostCapabilityProvider[];
  /** Observes every call; errors thrown here are ignored. */
  onCall?: (call: BridgeCall) => void;
}

export interface HostBridge {
  bridge: UniversalHostBridge;
  emit(capability: CapabilityId, event: string, payload: unknown): number;
  /** Subscriptions that have not been released; contract tests expect 0 after unmount. */
  activeSubscriptions(): number;
}

/** Typed handlers for one capability spec; each returns the method's `HostInvokeResult`. */
export type CapabilityHandlers<S extends CapabilitySpec> = {
  [M in keyof S["methods"]]: (
    params: S["methods"][M]["params"],
    host: HostHandlerContext,
  ) =>
    | HostInvokeResult<S["methods"][M]["result"]>
    | Promise<HostInvokeResult<S["methods"][M]["result"]>>;
};

export interface ProvideOptions {
  status?: HostCapabilityStatus;
  reason?: string;
  version?: string;
  acceptEvent?: (event: string) => boolean;
}

/** Type-checked provider for a capability this contract defines. */
export function provideCapability<Id extends KnownCapabilityId>(
  id: Id,
  handlers: CapabilityHandlers<CapabilityRegistry[Id]>,
  options: ProvideOptions = {},
): HostCapabilityProvider {
  return {
    ...options,
    id,
    methods: handlers as unknown as Record<string, CapabilityHandler>,
    events: capabilityDefinition(id)?.events ?? [],
  };
}

type Subscriber = (payload: unknown) => void;

export function createHostBridge(options: HostBridgeOptions): HostBridge {
  const providers = new Map<string, HostCapabilityProvider>();
  for (const provider of options.providers) {
    const parsed = parseCapabilityId(provider.id);
    if (!parsed) throw new TypeError(`invalid capability id: ${provider.id}`);
    if (provider.version !== undefined && versionMajor(provider.version) !== parsed.major) {
      throw new TypeError(`version ${provider.version} does not match ${provider.id}`);
    }
    providers.set(provider.id, provider);
  }
  const subscribers = new Map<string, Set<Subscriber>>();
  const record = (call: BridgeCall): void => {
    try {
      options.onCall?.(call);
    } catch {
      // fail-open: `onCall` only observes; an observer that throws must never affect the product.
    }
  };

  const emit = (capability: CapabilityId, event: string, payload: unknown): number => {
    if (!isJsonSerializable(payload ?? null)) {
      throw new TypeError(`event payload for ${capability} ${event} is not JSON data`);
    }
    const callbacks = [...(subscribers.get(topicKey(capability, event)) ?? [])];
    // Each subscriber gets its own copy, as it would across a real boundary.
    for (const callback of callbacks) deliver(callback, cloneJson(payload));
    return callbacks.length;
  };
  const context: HostHandlerContext = { product: options.info.product, emit };

  const usable = (capability: string): HostCapabilityProvider | undefined => {
    const provider = providers.get(capability);
    return provider && provider.status !== "unavailable" ? provider : undefined;
  };

  const invoke = async (capability: string, method: string, params?: Record<string, unknown>) => {
    const result = await runInvoke(usable(capability), capability, method, params, context);
    record({ kind: "invoke", capability, method, params, result });
    return result;
  };

  const bridge: UniversalHostBridge = {
    info: async () => {
      record({ kind: "info" });
      return { ...options.info };
    },
    capabilities: async () => {
      record({ kind: "capabilities" });
      return [...providers.values()].map(describe);
    },
    invoke: invoke as UniversalHostBridge["invoke"],
    subscribe: (capability, event, callback) => {
      const accepted = acceptsSubscription(usable(capability), event, callback);
      record({ kind: "subscribe", capability, event, accepted });
      if (!accepted) return () => {};
      const key = topicKey(capability, event);
      const set = subscribers.get(key) ?? new Set<Subscriber>();
      subscribers.set(key, set);
      // Wrap so the same callback subscribed twice needs two unsubscribes.
      const entry: Subscriber = (payload) => callback(payload);
      set.add(entry);
      return () => {
        set.delete(entry);
        if (set.size === 0 && subscribers.get(key) === set) subscribers.delete(key);
      };
    },
  };

  return {
    bridge,
    emit,
    activeSubscriptions: () => [...subscribers.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

async function runInvoke(
  provider: HostCapabilityProvider | undefined,
  capability: string,
  method: string,
  params: unknown,
  context: HostHandlerContext,
): Promise<HostInvokeResult> {
  try {
    if (!provider) return hostErr("UNSUPPORTED", `capability ${String(capability)} is not offered`);
    const handler =
      typeof method === "string" && Object.hasOwn(provider.methods, method)
        ? provider.methods[method]
        : undefined;
    if (!handler) {
      return hostErr("UNSUPPORTED", `${capability} has no method ${String(method)}`);
    }
    if (params !== undefined && (!isPlainObject(params) || !isJsonSerializable(params))) {
      return hostErr("INVALID_PARAMS", "params must be a JSON object");
    }
    // Handlers get a copy: neither side can keep a live reference to the other's objects.
    const result: unknown = await handler(
      cloneJson(params ?? {}) as Record<string, unknown>,
      context,
    );
    if (!isHostInvokeResult(result)) {
      return hostErr("INTERNAL_ERROR", `${capability} ${method} returned a malformed result`);
    }
    if (!result.ok) return result;
    if (!isJsonSerializable(result.data ?? null)) {
      return hostErr("INTERNAL_ERROR", `${capability} ${method} returned data that is not JSON`);
    }
    return { ok: true, data: cloneJson(result.data) };
  } catch (error) {
    return hostErr("INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
  }
}

function acceptsSubscription(
  provider: HostCapabilityProvider | undefined,
  event: unknown,
  callback: unknown,
): boolean {
  if (!provider || typeof event !== "string" || typeof callback !== "function") return false;
  if ((provider.events ?? []).includes(event)) return true;
  try {
    return provider.acceptEvent?.(event) === true;
  } catch {
    return false;
  }
}

function describe(provider: HostCapabilityProvider): HostCapabilityDescriptor {
  const parsed = parseCapabilityId(provider.id);
  const descriptor: HostCapabilityDescriptor = {
    name: parsed?.name ?? provider.id,
    version: provider.version ?? `${parsed?.major ?? 0}.0.0`,
    status: provider.status ?? "available",
    methods: Object.keys(provider.methods),
    events: [...(provider.events ?? [])],
  };
  if (provider.reason !== undefined) descriptor.reason = provider.reason;
  return descriptor;
}

function topicKey(capability: string, event: string): string {
  return `${capability}\u0000${event}`;
}

function deliver(callback: Subscriber, payload: unknown): void {
  try {
    callback(payload);
  } catch (error) {
    // A product's callback must not break the host or other subscribers.
    console.error("[od-platform] event subscriber failed", error);
  }
}
