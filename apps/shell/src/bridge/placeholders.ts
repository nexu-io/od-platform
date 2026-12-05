/**
 * B2a's capability providers: just enough for products to negotiate and mount. Each returns a
 * fixed value or `UNSUPPORTED`, and is offered as `degraded` so products and tests can tell.
 * B2b replaces them with the providers taken from openmotion (session, billing, tracking,
 * i18n, storage, theme). `chrome@1` is real where routing needs it (`chrome.ts`).
 */
import {
  hostErr,
  hostOk,
  parseEventTopic,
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
    provideCapability(
      "storage@1",
      {
        get: () => hostOk({ value: null }),
        set: () => hostErr("UNSUPPORTED", LATER),
        remove: () => hostOk(null),
      },
      PLACEHOLDER,
    ),
    provideCapability(
      "projects@1",
      { getActive: () => hostOk({ project: null }), setActive: () => hostOk(null) },
      PLACEHOLDER,
    ),
    provideCapability(
      "events@1",
      {
        // Delivered to the publishing product's own subscribers; across products in B2b.
        publish: ({ topic, payload }, host) => {
          const parsed = typeof topic === "string" ? parseEventTopic(topic) : null;
          if (!parsed) return hostErr("INVALID_PARAMS", "topic must be <namespace>:<name>");
          if (parsed.namespace !== host.product) {
            return hostErr(
              "POLICY_DENIED",
              `${host.product} may publish only under ${host.product}:`,
            );
          }
          return hostOk({ delivered: host.emit("events@1", topic, payload ?? null) });
        },
      },
      { ...PLACEHOLDER, acceptEvent: (event) => parseEventTopic(event) !== null },
    ),
  ];
}
