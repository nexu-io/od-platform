import {
  hostOk,
  provideCapability,
  type HostCapabilityProvider,
} from "@opendesignai/contracts";

const PLACEHOLDER = {
  status: "degraded",
  reason: "B2a placeholder; the provider arrives in B2b",
} as const;

export function placeholderProviders(): HostCapabilityProvider[] {
  return [
    provideCapability(
      "billing@1",
      {
        getSummary: () => hostOk({ available: false }),
        getResolutionCap: () => hostOk({ cap: null }),
        openUpgrade: () => hostOk({ opened: false }),
        openCheckout: () => hostOk({ opened: false }),
      },
      PLACEHOLDER,
    ),
  ];
}
