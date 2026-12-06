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
  type HostInvokeFailure,
  type HostInvokeResult,
  type InvokeOptions,
  type UniversalHostBridge,
} from "./bridge.ts";
import {
  capabilityDefinition,
  type CapabilityRegistry,
  type KnownCapabilityId,
} from "./capabilities/catalog.ts";
import type { CapabilitySpec } from "./capabilities/types.ts";
import { parseCapabilityId, versionMajor, type CapabilityId } from "./capability-id.ts";
import { readJson } from "./json-read.ts";
import { cloneJson, isPlainObject } from "./json.ts";

export interface HostHandlerContext {
  /** The product this bridge is bound to. */
  product: string;
  /** Delivers an event to the product's subscribers; returns how many callbacks ran. */
  emit(capability: CapabilityId, event: string, payload: unknown): number;
  signal?: AbortSignal;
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

/**
 * One call a product made, as reported to `onCall`. `params` and `result` are copies made for
 * the observer: neither is an object the product or a handler still holds. `params` is
 * `undefined` when the product passed none, or passed params that are not JSON data (the call
 * then failed with `INVALID_PARAMS`).
 */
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
  dispose?(): void;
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
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function timedOut(): HostInvokeFailure {
  return hostErr("TIMEOUT", "the invocation timed out");
}

function startTimeout(timeoutMs: number, expire: () => void): () => void {
  let remaining = Math.ceil(timeoutMs);
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    const delay = Math.min(remaining, MAX_TIMER_DELAY_MS);
    remaining -= delay;
    timer = setTimeout(remaining > 0 ? schedule : expire, delay);
  };
  schedule();
  return () => clearTimeout(timer);
}

export function createHostBridge(options: HostBridgeOptions): HostBridge {
  const product = options.info.product;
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
  const inFlight = new Set<() => void>();
  let disposed = false;
  const record = (call: BridgeCall): void => {
    try {
      options.onCall?.(call);
    } catch {
      // fail-open: `onCall` only observes; an observer that throws must never affect the product.
    }
  };

  const emit = (capability: CapabilityId, event: string, payload: unknown): number => {
    if (disposed) return 0;
    const read = readJson(payload ?? null, "payload");
    if (!read.ok) {
      throw new TypeError(
        `event payload for ${capability} ${event} is not JSON data: ${read.problem}`,
      );
    }
    const callbacks = [...(subscribers.get(topicKey(capability, event)) ?? [])];
    // Each subscriber gets its own copy, as it would across a real boundary.
    let delivered = 0;
    for (const callback of callbacks) {
      if (disposed) break;
      deliver(callback, cloneJson(read.value));
      delivered += 1;
    }
    return delivered;
  };

  const usable = (capability: string): HostCapabilityProvider | undefined => {
    const provider = providers.get(capability);
    return provider && provider.status !== "unavailable" ? provider : undefined;
  };

  const invoke = async (
    capability: string,
    method: string,
    params?: Record<string, unknown>,
    invokeOptions?: InvokeOptions,
  ) => {
    // Read once: the handler and the observer each get a copy of what was read.
    const read = params === undefined ? undefined : readJson(params, "params");
    const observed = read?.ok ? cloneJson(read.value) : undefined;
    const result = await runCall(capability, method, read, invokeOptions);
    const copy = cloneJson(result) as HostInvokeResult;
    record({ kind: "invoke", capability, method, params: observed, result: copy });
    return result;
  };

  async function runCall(
    capability: string,
    method: string,
    params: ReturnType<typeof readJson> | undefined,
    invokeOptions: InvokeOptions | undefined,
  ): Promise<HostInvokeResult> {
    if (disposed) return hostErr("UNSUPPORTED", "the host bridge has been disposed");
    try {
      const timeoutMs = invokeOptions?.timeoutMs;
      const caller = invokeOptions?.signal;
      const signal = caller === undefined ? undefined : AbortSignal.any([caller]);
      if (signal?.aborted) return hostErr("ABORTED", "the caller aborted the invocation");
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
        return hostErr("INVALID_PARAMS", "timeoutMs must be a non-negative finite number");
      }
      if (disposed) return hostErr("UNSUPPORTED", "the host bridge has been disposed");
      if (timeoutMs === 0) return timedOut();

      const controller = new AbortController();
      const cancelled = Promise.withResolvers<HostInvokeFailure>();
      const cancel = (failure: HostInvokeFailure) => {
        if (controller.signal.aborted) return;
        cancelled.resolve(failure);
        controller.abort(failure.error);
      };
      const abort = () => cancel(hostErr("ABORTED", "the caller aborted the invocation"));
      const dispose = () => cancel(hostErr("ABORTED", "the host bridge was disposed"));
      inFlight.add(dispose);
      signal?.addEventListener("abort", abort, { once: true });
      const stopTimeout =
        timeoutMs === undefined ? undefined : startTimeout(timeoutMs, () => cancel(timedOut()));
      try {
        const context: HostHandlerContext = {
          product,
          signal: controller.signal,
          emit: (id, event, payload) => (controller.signal.aborted ? 0 : emit(id, event, payload)),
        };
        return await Promise.race([
          cancelled.promise,
          runInvoke(usable(capability), capability, method, params, context),
        ]);
      } finally {
        inFlight.delete(dispose);
        signal?.removeEventListener("abort", abort);
        stopTimeout?.();
      }
    } catch (error) {
      return hostErr("INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
    }
  }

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
      const accepted = !disposed && acceptsSubscription(usable(capability), event, callback);
      record({ kind: "subscribe", capability, event, accepted });
      if (!accepted || disposed) return () => {};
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
    dispose() {
      if (disposed) return;
      disposed = true;
      subscribers.clear();
      for (const cancel of inFlight) cancel();
      inFlight.clear();
    },
  };
}

async function runInvoke(
  provider: HostCapabilityProvider | undefined,
  capability: string,
  method: string,
  params: ReturnType<typeof readJson> | undefined,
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
    if (params !== undefined && !params.ok) {
      return hostErr("INVALID_PARAMS", `params must be a JSON object: ${params.problem}`);
    }
    if (params !== undefined && !isPlainObject(params.value)) {
      return hostErr("INVALID_PARAMS", "params must be a JSON object");
    }
    // Handlers get a copy: neither side can keep a live reference to the other's objects.
    const result: unknown = await handler(
      (params?.value ?? {}) as Record<string, unknown>,
      context,
    );
    if (!isHostInvokeResult(result)) {
      return hostErr("INTERNAL_ERROR", `${capability} ${method} returned a malformed result`);
    }
    // The product gets a copy of the data or of the error, never the handler's objects.
    if (!result.ok) {
      const error = readJson(result.error, "error");
      if (!error.ok) {
        return hostErr(
          "INTERNAL_ERROR",
          `${capability} ${method} returned an error that is not JSON: ${error.problem}`,
        );
      }
      // Checked again on the copy: that is what the product gets.
      const failure = { ok: false, error: error.value };
      if (!isHostInvokeResult(failure)) {
        return hostErr("INTERNAL_ERROR", `${capability} ${method} returned a malformed result`);
      }
      return failure;
    }
    const data = readJson(result.data ?? null, "data");
    if (!data.ok) {
      return hostErr(
        "INTERNAL_ERROR",
        `${capability} ${method} returned data that is not JSON: ${data.problem}`,
      );
    }
    return { ok: true, data: data.value };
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
    // fail-open: a provider that cannot check an event leaves the subscription inert.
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
