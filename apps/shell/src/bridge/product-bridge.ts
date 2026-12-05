/**
 * One bridge per mounted product (contract §1.3), built with `createHostBridge` so the bridge
 * rules hold in one place. The wrapper tracks the product's subscriptions so the shell can
 * release whatever the product left behind when it unmounts, and refuses calls afterwards.
 */
import {
  createHostBridge,
  hostErr,
  SPEC_VERSION,
  type CapabilityId,
  type HostCapabilityDescriptor,
  type HostCapabilityProvider,
  type HostInvokeResult,
  type HostOffer,
  type UniversalHostBridge,
} from "@opendesignai/contracts";

/** @internal Exported for its tests; knip --production ignores it. */
export const SHELL_KIND = "od-shell";
/** @internal Exported for its tests; knip --production ignores it. */
export const SHELL_VERSION = "0.0.0";

export interface ProductBridge {
  bridge: UniversalHostBridge;
  emit(capability: CapabilityId, event: string, payload: unknown): number;
  activeSubscriptions(): number;
  /** Releases every subscription still open and refuses later calls; returns how many were left. */
  close(): number;
}

export function createProductBridge(
  product: string,
  providers: readonly HostCapabilityProvider[],
): ProductBridge {
  const host = createHostBridge({
    info: { hostKind: SHELL_KIND, shellVersion: SHELL_VERSION, specVersion: SPEC_VERSION, product },
    providers,
  });
  const open = new Set<() => void>();
  let closed = false;
  const invoke = (capability: string, method: string, params?: Record<string, unknown>) =>
    closed
      ? Promise.resolve<HostInvokeResult>(hostErr("UNSUPPORTED", `${product} is no longer mounted`))
      : host.bridge.invoke(capability, method, params);
  const bridge: UniversalHostBridge = {
    info: host.bridge.info,
    capabilities: host.bridge.capabilities,
    invoke: invoke as UniversalHostBridge["invoke"],
    subscribe(capability, event, callback) {
      if (closed) return () => {};
      const unsubscribe = host.bridge.subscribe(capability, event, callback);
      const release = () => {
        if (open.delete(release)) unsubscribe();
      };
      open.add(release);
      return release;
    },
  };
  return {
    bridge,
    emit: (capability, event, payload) => (closed ? 0 : host.emit(capability, event, payload)),
    activeSubscriptions: host.activeSubscriptions,
    close() {
      closed = true;
      const left = host.activeSubscriptions();
      for (const release of open) release();
      return left;
    },
  };
}

/** What the shell offers in negotiation: the providers' ids and statuses. */
export function offerOf(providers: readonly HostCapabilityProvider[]): HostOffer {
  return {
    specVersion: SPEC_VERSION,
    capabilities: providers.map((provider): HostCapabilityDescriptor => {
      const at = provider.id.lastIndexOf("@");
      return {
        name: provider.id.slice(0, at),
        version: provider.version ?? `${provider.id.slice(at + 1)}.0.0`,
        status: provider.status ?? "available",
      };
    }),
  };
}
