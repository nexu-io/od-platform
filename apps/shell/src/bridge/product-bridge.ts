/**
 * One bridge per mounted product (contract §1.3), built with `createHostBridge` so the bridge
 * rules hold in one place. The shell records how many subscriptions a product leaves behind
 * when it unmounts.
 */
import {
  createHostBridge,
  SPEC_VERSION,
  type CapabilityId,
  type HostCapabilityDescriptor,
  type HostCapabilityProvider,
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
  return {
    bridge: host.bridge,
    emit: host.emit,
    activeSubscriptions: host.activeSubscriptions,
    close() {
      const left = host.activeSubscriptions();
      host.dispose?.();
      return left;
    },
  };
}

/** What the shell offers in negotiation: the providers' ids and statuses. */
export function offerOf(
  providers: readonly Pick<HostCapabilityProvider, "id" | "version" | "status">[],
): HostOffer {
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
