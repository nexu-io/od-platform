import { isPlainObject } from "@opendesignai/contracts";
import type { createPersistence } from "../storage/persistence.ts";

const attributionKey = "auth.one-tap-attribution";
const fields = {
  utmSource: ["utm_source", "s"],
  utmMedium: ["utm_medium", "m"],
  utmCampaign: ["utm_campaign", "c"],
  utmContent: ["utm_content", "ct"],
  utmTerm: ["utm_term", "tm"],
  referralCode: ["ref"],
  landingPath: ["landing_path", "lp"],
  odOrigin: ["od_origin", "sourceProduct"],
  odEntryId: ["od_entry_id", "entryId"],
  odEntrySource: ["od_entry_source", "sourceDetail"],
  odEntryAt: ["od_entry_at", "entryOccurredAt"],
} as const;
type Attribution = Partial<Record<keyof typeof fields, string>>;

function clean(value: unknown) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed && trimmed.length <= 256) return trimmed;
}

function fromObject(value: unknown): Attribution {
  if (!isPlainObject(value)) return {};
  const attribution: Attribution = {};
  for (const [field, aliases] of Object.entries(fields)) {
    const names = [field, ...aliases];
    const match = names.map((name) => clean(value[name])).find((entry) => entry !== undefined);
    if (match) attribution[field as keyof Attribution] = match;
  }
  return attribution;
}

function parse(raw: string | null): Attribution {
  if (!raw) return {};
  try {
    return fromObject(JSON.parse(raw));
  } catch {
    // fail-open: malformed cached attribution is optional.
    return {};
  }
}

function fromLandingCookie() {
  const cookie = document.cookie.split(/; */u).find((entry) => entry.startsWith("od_attr="));
  if (!cookie) return {};
  try {
    const raw: unknown = JSON.parse(decodeURIComponent(cookie.slice("od_attr=".length)));
    if (!isPlainObject(raw)) return {};
    const { ref, ...values } = raw;
    const result = fromObject(values);
    const referringHost = clean(ref);
    if (!result.utmSource && referringHost) {
      result.utmSource = referringHost;
      result.utmMedium ??= "referrer";
    }
    return result;
  } catch {
    // fail-open: malformed cookie data must not prevent sign-in.
    return {};
  }
}

function fromUrl() {
  const attribution = fromObject(Object.fromEntries(new URLSearchParams(location.search)));
  if (Object.keys(attribution).length > 0) attribution.landingPath = location.pathname;
  return attribution;
}

export function oneTapAttribution(storage: ReturnType<typeof createPersistence>["shell"]) {
  function stored(key: string) {
    try {
      return parse(storage.get(key));
    } catch {
      // fail-open: the cookie and URL are still available without stored attribution.
      return {};
    }
  }

  return {
    capture() {
      const landing = fromUrl();
      if (Object.keys(landing).length === 0) return;
      try {
        storage.set(attributionKey, JSON.stringify({ ...stored(attributionKey), ...landing }));
      } catch {
        // fail-open: the current URL can still provide attribution without a persisted copy.
        return;
      }
    },
    collect() {
      const { referralCode, odOrigin, odEntryId, odEntrySource, odEntryAt, ...attribution } = {
        ...fromLandingCookie(),
        ...stored(attributionKey),
        ...fromUrl(),
      };
      const odEntry = {
        ...(odOrigin && { sourceProduct: odOrigin }),
        ...(odEntryId && { entryId: odEntryId }),
        ...(odEntrySource && { sourceDetail: odEntrySource }),
        ...(odEntryAt && { entryOccurredAt: odEntryAt }),
      };
      return {
        attribution: {
          landingPath: location.pathname,
          ...attribution,
          ...(Object.keys(odEntry).length > 0 && { odEntry }),
        },
        ...(referralCode && { referralCode }),
      };
    },
  };
}
