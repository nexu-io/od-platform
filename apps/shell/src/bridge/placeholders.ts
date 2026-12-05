import {
  hostErr,
  hostOk,
  provideCapability,
  type HostCapabilityProvider,
} from "@opendesignai/contracts";

const PLACEHOLDER = {
  status: "degraded",
  reason: "B2a placeholder; the provider arrives in B2b",
} as const;
const LATER = "not provided by the B2a shell; arrives in B2b";

export function placeholderProviders(locale: string): HostCapabilityProvider[] {
  return [
    provideCapability(
      "session@1",
      {
        getAccount: () => hostOk({ state: "unavailable" }),
        reportAuthFailure: () => hostOk({ handled: false }),
        savePendingIntent: () => hostErr("UNSUPPORTED", LATER),
        readPendingIntent: () => hostOk({ intent: null }),
        clearPendingIntent: () => hostOk(null),
      },
      PLACEHOLDER,
    ),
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
    provideCapability(
      "tracking@1",
      { track: () => hostOk({ accepted: false }), flush: () => hostOk(null) },
      PLACEHOLDER,
    ),
    provideCapability(
      "i18n@1",
      {
        getLocale: () => hostOk({ locale }),
        setLocale: ({ locale: next }) =>
          next === locale
            ? hostOk({ locale })
            : hostErr("INVALID_PARAMS", `the B2a shell only offers ${locale}`),
        listLocales: () => hostOk({ locales: [{ code: locale, label: locale }] }),
      },
      PLACEHOLDER,
    ),
  ];
}
