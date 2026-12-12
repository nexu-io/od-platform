/** In-memory implementations of every v1 capability, used by the fake host. */
import { hostErr, hostOk, type HostInvokeFailure } from "../bridge.ts";
import type { CampaignPlacement } from "../capabilities/campaigns.ts";
import type { BillingSummary } from "../capabilities/billing.ts";
import type { LeaveGuard, NavigateRequest } from "../capabilities/chrome.ts";
import { parseEventTopic } from "../capabilities/events.ts";
import type { LocaleOption } from "../capabilities/i18n.ts";
import type { ModelCatalog } from "../capabilities/models.ts";
import type { ProjectRef } from "../capabilities/projects.ts";
import type { PendingIntent, SessionAccount } from "../capabilities/session.ts";
import {
  isStorageKey,
  STORAGE_KEY_PREFIX,
  storageKey,
  type StorageArea,
} from "../capabilities/storage.ts";
import type { TrackEvent } from "../capabilities/tracking.ts";
import { provideCapability, type HostCapabilityProvider } from "../host-bridge.ts";
import type { JsonValue } from "../json.ts";
import type { LegacyStorageKey } from "../manifest.ts";
import { isInAppPath } from "../paths.ts";
import type { createFakeLeave } from "./fake-leave.ts";
import { defaultFakeLocales } from "./fake-locales.ts";

/** Everything the fake host remembers; tests read and seed it directly. */
export interface FakeHostState {
  account: SessionAccount;
  billing: BillingSummary;
  models: ModelCatalog;
  campaigns?: { serverTime: string; placements: CampaignPlacement[] };
  locale: string;
  locales: LocaleOption[];
  /** Storage as the host writes it, keyed by the full `storageKey()`, e.g. `od.motion.v1.drafts`. */
  storage: Record<StorageArea, Map<string, string>>;
  pendingIntent: PendingIntent | null;
  title: string | null;
  leaveGuard: LeaveGuard | null;
  leaveGuards?: Map<string, LeaveGuard>;
  activeProject: ProjectRef | null;
  /** `chrome@1` navigation-like calls, in order: navigate, back, openSettings, requestSignIn. */
  chrome: { method: string; params: Record<string, unknown> }[];
  /** Billing flows the product opened: openUpgrade and openCheckout. */
  billingFlows: { method: string; params: Record<string, unknown> }[];
  /** Events as the shell records them: what the product sent, plus the shell's product id. */
  tracked: (TrackEvent & { product: string })[];
  published: { topic: string; payload: JsonValue }[];
}

export function defaultFakeHostState(): FakeHostState {
  return {
    account: {
      state: "signed-in",
      user: { id: "user-1", name: "Test User", email: "test@example.com" },
      workspace: { id: "ws-1", name: "Test Workspace", role: "owner" },
      guestMode: false,
    },
    billing: { available: true, plan: "free", balance: null },
    models: {
      status: "ready",
      gateway: "opendesign",
      models: [
        {
          id: "opendesign:image-1",
          provider: "opendesign",
          modelId: "image-1",
          label: "Image 1",
          kind: "image",
          enabled: true,
        },
      ],
      defaults: { image: "opendesign:image-1" },
    },
    locale: "en",
    locales: defaultFakeLocales(),
    storage: { local: new Map(), session: new Map() },
    pendingIntent: null,
    title: null,
    leaveGuard: null,
    activeProject: null,
    chrome: [],
    billingFlows: [],
    tracked: [],
    published: [],
  };
}

const AREAS = new Set<unknown>(["local", "session"]);

function area(value: unknown): StorageArea | null {
  if (value === undefined) return "local";
  return AREAS.has(value) ? (value as StorageArea) : null;
}

/** `INVALID_PARAMS` for the first given path that is present and not an in-app path. */
function invalidPath(paths: Record<string, unknown>): HostInvokeFailure | null {
  for (const [name, value] of Object.entries(paths)) {
    if (value !== undefined && !isInAppPath(value)) {
      return hostErr("INVALID_PARAMS", `${name} must be an in-app path`);
    }
  }
  return null;
}

function invalidIntent(intent: PendingIntent | undefined): HostInvokeFailure | null {
  if (typeof intent?.action === "string" && isInAppPath(intent.returnTo)) return null;
  return hostErr("INVALID_PARAMS", "intent needs an action and an in-app returnTo");
}

/** Real shells check against an allowlist of billing origins; the fake one wants https:. */
function isCheckoutUrl(url: unknown): boolean {
  if (url === undefined || isInAppPath(url)) return true;
  if (typeof url !== "string" || !URL.canParse(url)) return false;
  return new URL(url).protocol === "https:";
}

/** How the fake shell binds the product, as a real shell would from its manifest. */
export interface FakeBinding {
  storageSchemaVersion: number;
  trackingProduct: string;
  legacyKeys?: readonly LegacyStorageKey[];
}

export function fakeProviders(
  state: FakeHostState,
  binding: FakeBinding,
  leave: ReturnType<typeof createFakeLeave>,
): HostCapabilityProvider[] {
  return [
    provideCapability("session@1", {
      getAccount: () => hostOk(state.account),
      reportAuthFailure: ({ status, returnTo }) => {
        const bad = invalidPath({ returnTo });
        if (bad) return bad;
        if (status === 401) {
          return hostOk({ handled: true, kind: "auth_required", sessionExpired: true });
        }
        if (status === 503) return hostOk({ handled: true, kind: "auth_unavailable" });
        return hostOk({ handled: false });
      },
      savePendingIntent: ({ intent }) => {
        const bad = invalidIntent(intent);
        if (bad) return bad;
        state.pendingIntent = intent;
        return hostOk(null);
      },
      readPendingIntent: () => hostOk({ intent: state.pendingIntent }),
      clearPendingIntent: () => {
        state.pendingIntent = null;
        return hostOk(null);
      },
    }),
    provideCapability("billing@1", {
      getSummary: () => hostOk(state.billing),
      getResolutionCap: () => hostOk({ cap: null }),
      openUpgrade: (params) => {
        const bad = invalidPath({ returnTo: params.returnTo });
        if (bad) return bad;
        state.billingFlows.push({ method: "openUpgrade", params });
        return hostOk({ opened: true });
      },
      openCheckout: (params) => {
        if (!isCheckoutUrl(params.url)) {
          return hostErr("POLICY_DENIED", "checkout URLs must be https: or in-app paths");
        }
        state.billingFlows.push({ method: "openCheckout", params });
        return hostOk({ opened: true });
      },
    }),
    provideCapability("tracking@1", {
      track: (params) => {
        if (typeof params.event !== "string" || params.event.length === 0) {
          return hostErr("INVALID_PARAMS", "event must be a non-empty string");
        }
        // The shell adds the product id; a `product` the product sends never wins.
        state.tracked.push({ ...params, product: binding.trackingProduct });
        return hostOk({ accepted: true });
      },
      flush: () => hostOk(null),
    }),
    provideCapability("i18n@1", {
      getLocale: () => hostOk({ locale: state.locale }),
      setLocale: ({ locale }, host) => {
        if (!state.locales.some((option) => option.code === locale)) {
          return hostErr("INVALID_PARAMS", `unsupported locale: ${String(locale)}`);
        }
        state.locale = locale;
        host.emit("i18n@1", "localeChanged", { locale });
        return hostOk({ locale });
      },
      listLocales: () => hostOk({ locales: state.locales }),
    }),
    storageProvider(state, binding),
    provideCapability("projects@1", {
      getActive: () => hostOk({ project: state.activeProject }),
      setActive: ({ project }, host) => {
        if (project !== null && typeof project?.id !== "string") {
          return hostErr("INVALID_PARAMS", "project must be null or have an id");
        }
        if (project !== null && project.href !== undefined && !isInAppPath(project.href)) {
          return hostErr("INVALID_PARAMS", "project.href must be an in-app path");
        }
        state.activeProject = project;
        host.emit("projects@1", "activeChanged", { project });
        return hostOk(null);
      },
    }),
    chromeProvider(state, leave),
    provideCapability(
      "events@1",
      {
        publish: ({ topic, payload }, host) => {
          const parsed = typeof topic === "string" ? parseEventTopic(topic) : null;
          if (!parsed) return hostErr("INVALID_PARAMS", `malformed topic: ${String(topic)}`);
          if (parsed.namespace !== host.product) {
            return hostErr("POLICY_DENIED", `products publish only under "${host.product}:"`);
          }
          state.published.push({ topic, payload: payload ?? null });
          return hostOk({ delivered: host.emit("events@1", topic, payload ?? null) });
        },
      },
      { acceptEvent: (event) => parseEventTopic(event) !== null },
    ),
    provideCapability("campaigns@1", {
      list: ({ placement }) => {
        if (placement !== undefined && (typeof placement !== "string" || !placement.trim()))
          return hostErr("INVALID_PARAMS", "placement must be a non-empty string");
        const { serverTime, placements } = state.campaigns ?? {
          serverTime: new Date().toISOString(),
          placements: [],
        };
        return hostOk({
          serverTime,
          placements:
            placement === undefined
              ? placements
              : placements.filter((slot) => slot.placement === placement),
        });
      },
    }),
    provideCapability("models@1", {
      listModels: ({ kind }) =>
        hostOk(
          kind === undefined
            ? state.models
            : { ...state.models, models: state.models.models.filter((m) => m.kind === kind) },
        ),
    }),
  ];
}

const migratedKeys = new WeakMap<Map<string, string>, Set<string>>();

function legacyKeyFor(
  rules: readonly LegacyStorageKey[],
  key: string,
  store: StorageArea,
): string | undefined {
  for (const rule of rules) {
    if ((rule.area ?? "local") !== store) continue;
    let legacy: string;
    if (rule.key.endsWith("*")) {
      const prefix = rule.key.slice(0, -1);
      if (!key.startsWith(prefix) || !rule.legacy.endsWith("*")) continue;
      legacy = rule.legacy.slice(0, -1) + key.slice(prefix.length);
    } else {
      if (rule.key !== key) continue;
      legacy = rule.legacy;
    }
    if (!legacy.startsWith(STORAGE_KEY_PREFIX)) return legacy;
  }
  return undefined;
}

function markMigrated(map: Map<string, string>, key: string): void {
  const migrated = migratedKeys.get(map) ?? new Set<string>();
  migrated.add(key);
  migratedKeys.set(map, migrated);
}

function storageProvider(state: FakeHostState, binding: FakeBinding): HostCapabilityProvider {
  const target = (params: { key?: unknown; area?: unknown }, product: string) => {
    const store = area(params.area);
    if (!store) return hostErr("INVALID_PARAMS", 'area must be "local" or "session"');
    if (!isStorageKey(params.key)) return hostErr("INVALID_PARAMS", "invalid storage key");
    return {
      map: state.storage[store],
      key: storageKey(product, params.key, binding.storageSchemaVersion),
      legacy: legacyKeyFor(binding.legacyKeys ?? [], params.key, store),
    };
  };
  return provideCapability("storage@1", {
    get: (params, host) => {
      const found = target(params, host.product);
      if ("ok" in found) return found;
      const { map, key, legacy } = found;
      const current = map.get(key);
      if (current !== undefined) return hostOk({ value: current });
      if (legacy !== undefined && !migratedKeys.get(map)?.has(key)) {
        const old = map.get(legacy);
        if (old !== undefined) {
          map.set(key, old);
          markMigrated(map, key);
          return hostOk({ value: old });
        }
      }
      return hostOk({ value: null });
    },
    set: (params, host) => {
      const found = target(params, host.product);
      if ("ok" in found) return found;
      if (typeof params.value !== "string")
        return hostErr("INVALID_PARAMS", "value must be a string");
      found.map.set(found.key, params.value);
      return hostOk(null);
    },
    remove: (params, host) => {
      const found = target(params, host.product);
      if ("ok" in found) return found;
      found.map.delete(found.key);
      if (found.legacy !== undefined) markMigrated(found.map, found.key);
      return hostOk(null);
    },
  });
}

function chromeProvider(
  state: FakeHostState,
  leave: ReturnType<typeof createFakeLeave>,
): HostCapabilityProvider {
  const record = (method: string, params: Record<string, unknown>) => {
    state.chrome.push({ method, params });
    return hostOk(null);
  };
  return provideCapability("chrome@1", {
    navigate: (params: NavigateRequest) => {
      if (!isInAppPath(params.to)) return hostErr("INVALID_PARAMS", "to must be an in-app path");
      return record("navigate", params);
    },
    back: (params) => invalidPath({ fallback: params.fallback }) ?? record("back", params),
    openSettings: (params) => record("openSettings", params),
    requestSignIn: (params) => {
      const bad =
        invalidPath({ returnTo: params.returnTo }) ??
        (params.intent === undefined ? null : invalidIntent(params.intent));
      if (bad) return bad;
      state.chrome.push({ method: "requestSignIn", params });
      return hostOk({ started: true });
    },
    // The fake host never touches document.title, so the side-effect check sees only the product.
    setTitle: ({ title }) => {
      if (title !== null && typeof title !== "string") {
        return hostErr("INVALID_PARAMS", "title must be a string or null");
      }
      state.title = title;
      return hostOk(null);
    },
    setLeaveGuard: leave.set,
    confirmLeave: leave.confirm,
  });
}
