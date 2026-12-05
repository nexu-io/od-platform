/**
 * A fake shell for contract tests: an in-memory bridge that implements every v1 capability,
 * records every call, and lets the test choose which capabilities it offers.
 */
import type { HostCapabilityStatus } from "../bridge.ts";
import { CAPABILITIES_V1 } from "../capabilities/catalog.ts";
import type { ChromeV1 } from "../capabilities/chrome.ts";
import { DEFAULT_STORAGE_SCHEMA_VERSION } from "../capabilities/storage.ts";
import type { CapabilityId } from "../capability-id.ts";
import {
  createHostBridge,
  type BridgeCall,
  type CapabilityHandler,
  type HostCapabilityProvider,
} from "../host-bridge.ts";
import { SPEC_VERSION, type LegacyStorageKey } from "../manifest.ts";
import type { MountContext, RuntimeEnv } from "../mount.ts";
import type { HostOffer } from "../negotiate.ts";
import { productBasePath } from "../product-binding.ts";
import { defaultFakeHostState, fakeProviders, type FakeHostState } from "./fake-capabilities.ts";
import { createFakeLeave } from "./fake-leave.ts";

export interface FakeHostOptions {
  /** Product the bridge is bound to (storage prefix, event namespace). */
  product: string;
  /** Schema version in storage keys, as the manifest's `od.storage.schemaVersion`; defaults to 1. */
  storageSchemaVersion?: number;
  legacyKeys?: readonly LegacyStorageKey[];
  /** Product id the shell adds to analytics events, as `od.tracking.product`; defaults to `product`. */
  trackingProduct?: string;
  /** Capabilities to offer; defaults to every v1 capability. */
  capabilities?: readonly CapabilityId[];
  /** Offer some capabilities with another status, e.g. `{ "models@1": "degraded" }`. */
  status?: Readonly<Partial<Record<CapabilityId, HostCapabilityStatus>>>;
  /** Highest manifest `specVersion` the fake host accepts; defaults to this package's. */
  specVersion?: string;
  /** `MountContext.basePath`; defaults to `/<product>`, the only one a real shell uses. */
  basePath?: string;
  /** `MountContext.env`; defaults to `{ mode: "web", features: {} }`. */
  env?: Partial<RuntimeEnv>;
  /** Seeds the host state (account, billing, locale, models, …). */
  state?: Partial<FakeHostState>;
  /** Replaces or adds method handlers: `{ "billing@1": { getSummary: () => hostOk(…) } }`. */
  handlers?: Readonly<Partial<Record<CapabilityId, Record<string, CapabilityHandler>>>>;
}

export interface FakeHost {
  product: string;
  bridge: MountContext["bridge"];
  /** Every bridge call, in order. */
  calls: BridgeCall[];
  state: FakeHostState;
  /** A mount context bound to this host. */
  context(): MountContext;
  /** What this host offers, for `negotiate()`. */
  offer(): HostOffer;
  /** Pushes an event to the product's subscribers, as the shell would. */
  emit(capability: CapabilityId, event: string, payload: unknown): number;
  activeSubscriptions(): number;
  /** Capability ids the product invoked or subscribed to, in first-use order. */
  usedCapabilities(): string[];
}

const leaveControllers = new WeakMap<FakeHost, ReturnType<typeof createFakeLeave>>();

export async function requestFakeLeave(
  host: FakeHost,
  reason: ChromeV1["events"]["leaveRequested"]["reason"] = "navigate",
  timeoutMs?: number,
): Promise<boolean> {
  const leave = leaveControllers.get(host);
  if (!leave) throw new TypeError("host must come from createFakeHost()");
  return leave.request(
    (payload) => host.emit("chrome@1", "leaveRequested", payload),
    reason,
    timeoutMs,
  );
}

export function createFakeHost(options: FakeHostOptions): FakeHost {
  const state: FakeHostState = { ...defaultFakeHostState(), ...options.state };
  const leave = createFakeLeave(state);
  const offered = new Set<string>(options.capabilities ?? CAPABILITIES_V1.map((d) => d.id));
  const providers = fakeProviders(
    state,
    {
      storageSchemaVersion: options.storageSchemaVersion ?? DEFAULT_STORAGE_SCHEMA_VERSION,
      trackingProduct: options.trackingProduct ?? options.product,
      ...(options.legacyKeys && { legacyKeys: options.legacyKeys }),
    },
    leave,
  )
    .filter((provider) => offered.has(provider.id))
    .map((provider) => customise(provider, options));
  for (const [id, handlers] of Object.entries(options.handlers ?? {})) {
    if (offered.has(id) && !providers.some((provider) => provider.id === id) && handlers) {
      providers.push({ id: id as CapabilityId, methods: handlers });
    }
  }
  const specVersion = options.specVersion ?? SPEC_VERSION;
  const calls: BridgeCall[] = [];
  const host = createHostBridge({
    info: { hostKind: "fake", shellVersion: "0.0.0-fake", specVersion, product: options.product },
    providers,
    onCall: (call) => calls.push(call),
  });
  const env: RuntimeEnv = { mode: "web", features: {}, ...options.env };

  const fake: FakeHost = {
    product: options.product,
    bridge: host.bridge,
    calls,
    state,
    context: () => ({
      bridge: host.bridge,
      basePath: options.basePath ?? productBasePath(options.product),
      locale: state.locale,
      env,
    }),
    offer: () => ({
      specVersion,
      capabilities: providers.map((provider) => ({
        name: provider.id.slice(0, provider.id.lastIndexOf("@")),
        version: `${provider.id.slice(provider.id.lastIndexOf("@") + 1)}.0.0`,
        status: provider.status ?? "available",
      })),
    }),
    emit: host.emit,
    activeSubscriptions: host.activeSubscriptions,
    usedCapabilities: () => {
      const used: string[] = [];
      for (const call of calls) {
        if (
          (call.kind === "invoke" || call.kind === "subscribe") &&
          !used.includes(call.capability)
        ) {
          used.push(call.capability);
        }
      }
      return used;
    },
  };
  leaveControllers.set(fake, leave);
  return fake;
}

function customise(
  provider: HostCapabilityProvider,
  options: FakeHostOptions,
): HostCapabilityProvider {
  const status = options.status?.[provider.id];
  const overrides = options.handlers?.[provider.id];
  return {
    ...provider,
    ...(status ? { status } : {}),
    methods: overrides ? { ...provider.methods, ...overrides } : provider.methods,
  };
}
