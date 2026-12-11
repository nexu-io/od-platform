/**
 * `@opendesignai/shell-sdk`: what product apps use to talk to the shell.
 *
 * A typed layer over the four host bridge methods. Each capability is a group of methods
 * (`sdk.session.getAccount()`) plus `on(event, callback)` for its events. Every method
 * resolves to a `HostInvokeResult`; nothing here throws, even when the bridge misbehaves.
 *
 * ```ts
 * export async function mount(el: HTMLElement, ctx: MountContext) {
 *   const sdk = await connectShell(ctx.bridge);
 *   const account = await sdk.session.getAccount();
 *   if (sdk.models) { … } // optional capability: undefined when the shell lacks it
 * }
 * ```
 */
import {
  capabilityDefinition,
  CHROME_V1,
  hostErr,
  toCapabilityId,
  type CapabilityId,
  type CapabilityRegistry,
  type CapabilitySpec,
  type HostCapabilityDescriptor,
  type HostInvokeResult,
  type InvokeOptions,
  type KnownCapabilityId,
  type JsonObject,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import type { CampaignPlacement } from "../../../registry/campaign-types.ts";
import { shellFetch } from "./fetch.ts";
import { invoke, invokeLeaveConfirmation } from "./invoke.ts";

export type { CampaignPlacement };
export { shellFetch, subscribeReleaseMismatch } from "./fetch.ts";
export {
  createProductFeatures,
  createShellFeatures,
  type FeatureClient,
  type FeatureClientOptions,
  type FeatureContext,
  type FeatureEvaluation,
} from "./openfeature.ts";
export { subscribeFeatureDecision } from "./features.ts";
export type { FeatureDecision, FeatureObservation } from "@opendesignai/contracts";

export type {
  CapabilityId,
  HostInvokeResult,
  MountContext,
  MountHandle,
  ProductManifest,
  ProductMount,
} from "@opendesignai/contracts";

type Params<S extends CapabilitySpec, M extends keyof S["methods"]> = S["methods"][M]["params"];
type Result<S extends CapabilitySpec, M extends keyof S["methods"]> = Promise<
  HostInvokeResult<S["methods"][M]["result"]>
>;

/** Typed methods of one capability; params are optional when every field is. */
export type MethodClient<S extends CapabilitySpec> = {
  readonly [M in keyof S["methods"]]: {} extends Params<S, M>
    ? (params?: Params<S, M>) => Result<S, M>
    : (params: Params<S, M>) => Result<S, M>;
};

export type EventClient<S extends CapabilitySpec> = {
  /** Subscribes to one of the capability's events; returns the unsubscribe function. */
  on<E extends keyof S["events"] & string>(
    event: E,
    callback: (payload: S["events"][E]) => void,
  ): () => void;
};

/** One capability as a group: its methods plus `on` (so no capability may name a method `on`). */
export type CapabilityClient<Id extends KnownCapabilityId> = MethodClient<CapabilityRegistry[Id]> &
  EventClient<CapabilityRegistry[Id]>;

export interface CampaignsClient {
  list(params?: { placement?: string }): Promise<
    HostInvokeResult<{
      serverTime: string;
      placements: CampaignPlacement[];
    }>
  >;
  on(event: "changed", callback: (payload: null) => void): () => void;
}

export interface ViewReport {
  /** The committed in-app pathname, search and hash, including the product basename. */
  href: string;
  /** Null invalidates the previous report while the next view settles. */
  view: { route: string; params: JsonObject } | null;
}

export interface ShellSdk {
  bridge: UniversalHostBridge;
  /** A same-origin gateway fetch carrying the document release ID. */
  fetch?: typeof shellFetch;
  /** True when the shell offers the capability with status `available` or `degraded`. */
  available(id: CapabilityId): boolean;
  session: CapabilityClient<"session@1">;
  billing: CapabilityClient<"billing@1">;
  tracking: CapabilityClient<"tracking@1">;
  i18n: CapabilityClient<"i18n@1">;
  storage: CapabilityClient<"storage@1">;
  projects: CapabilityClient<"projects@1">;
  chrome: CapabilityClient<"chrome@1">;
  /** Publish with `events.publish({ topic, payload })`; subscribe with `events.on(topic, …)`. */
  events: CapabilityClient<"events@1">;
  /** Optional capability: undefined when the shell does not offer `models@1`. */
  models: CapabilityClient<"models@1"> | undefined;
  /** Optional UI capability for the product's active campaign placements. */
  campaigns?: CampaignsClient;
  /** Present only in test shells that explicitly enable the view probe. */
  reportView?: (report: ViewReport) => Promise<HostInvokeResult<null>>;
}

/**
 * Builds the SDK from a bridge and the shell's capability list (`await bridge.capabilities()`).
 * Groups for capabilities the shell lacks still exist and resolve to `UNSUPPORTED`, except
 * optional ones (`models` and `campaigns`), which are `undefined`; check `available()` for the rest.
 */
export function createShellSdk(
  bridge: UniversalHostBridge,
  capabilities: readonly HostCapabilityDescriptor[],
): ShellSdk {
  const offered = new Set<string>();
  const chromeMethods = new Set<string>();
  for (const descriptor of capabilities as readonly unknown[]) {
    // A shell that breaks the contract may list entries that are not descriptors: skip them.
    if (typeof descriptor !== "object" || descriptor === null) continue;
    const { name, version, status } = descriptor as HostCapabilityDescriptor;
    const id = toCapabilityId(name, version);
    if (!id || status === "unavailable") continue;
    offered.add(id);
    if (id === "chrome@1") {
      const { methods } = descriptor as HostCapabilityDescriptor;
      if (Array.isArray(methods)) {
        for (const method of CHROME_V1.optionalMethods ?? []) {
          if (methods.includes(method)) chromeMethods.add(method);
        }
      }
    }
  }
  return sdkForBridge(bridge, (id) => offered.has(id), offered.has("models@1"), [...chromeMethods]);
}

export function withInvokeOptions(sdk: ShellSdk, options: InvokeOptions): ShellSdk {
  const original = sdk.bridge;
  const defaults = { ...options };
  const bridge: UniversalHostBridge = {
    info: () => original.info(),
    capabilities: () => original.capabilities(),
    invoke: (capability, method, params, overrides) =>
      original.invoke(capability, method, params, { ...defaults, ...overrides }),
    subscribe: (capability, event, callback) => original.subscribe(capability, event, callback),
  };
  const chromeMethods = (CHROME_V1.optionalMethods ?? []).filter((method) =>
    Object.hasOwn(sdk.chrome, method),
  );
  return sdkForBridge(bridge, (id) => sdk.available(id), sdk.models !== undefined, chromeMethods);
}

export async function confirmLeave(
  sdk: ShellSdk,
  requestId: string,
): Promise<HostInvokeResult<null>> {
  if (sdk.chrome.confirmLeave === undefined) {
    return hostErr("UNSUPPORTED", "the shell did not advertise chrome@1 confirmLeave");
  }
  return invokeLeaveConfirmation(sdk.bridge, requestId);
}

function sdkForBridge(
  bridge: UniversalHostBridge,
  available: ShellSdk["available"],
  includeModels: boolean,
  chromeMethods: readonly string[],
): ShellSdk {
  return Object.freeze({
    bridge,
    fetch: shellFetch,
    available,
    session: client(bridge, "session@1"),
    billing: client(bridge, "billing@1"),
    tracking: client(bridge, "tracking@1"),
    i18n: client(bridge, "i18n@1"),
    storage: client(bridge, "storage@1"),
    projects: client(bridge, "projects@1"),
    chrome: client(bridge, "chrome@1", chromeMethods),
    events: client(bridge, "events@1"),
    models: includeModels ? client(bridge, "models@1") : undefined,
    ...(available("campaigns@1") && { campaigns: campaignsClient(bridge) }),
    ...(available("viewProbe@1") && {
      reportView: (report: ViewReport) =>
        invoke(bridge, "viewProbe@1", "reportView", { ...report }) as Promise<
          HostInvokeResult<null>
        >,
    }),
  });
}

/**
 * Asks the shell for its capabilities, then builds the SDK. Never rejects: if the shell cannot
 * list them (`capabilities()` throws, rejects or returns something other than a list), the SDK
 * offers none, so `available()` is false and `models` undefined, while the core groups still
 * call the bridge.
 */
export async function connectShell(bridge: UniversalHostBridge): Promise<ShellSdk> {
  let capabilities: HostCapabilityDescriptor[] = [];
  try {
    const listed: unknown = await bridge.capabilities();
    if (Array.isArray(listed)) capabilities = listed as HostCapabilityDescriptor[];
  } catch {
    // fail-open: a shell that cannot list capabilities offers none; `connectShell` never rejects.
  }
  return createShellSdk(bridge, capabilities);
}

function client<Id extends KnownCapabilityId>(
  bridge: UniversalHostBridge,
  id: Id,
  optionalMethods: readonly string[] = [],
): CapabilityClient<Id> {
  const group: Record<string, unknown> = {};
  for (const method of [...(capabilityDefinition(id)?.methods ?? []), ...optionalMethods]) {
    group[method] = (params?: Record<string, unknown>) => invoke(bridge, id, method, params);
  }
  group.on = (event: string, callback: (payload: unknown) => void) =>
    subscribe(bridge, id, event, callback);
  return Object.freeze(group) as CapabilityClient<Id>;
}

function campaignsClient(bridge: UniversalHostBridge): CampaignsClient {
  const group: CampaignsClient = {
    list: (params) =>
      invoke(bridge, "campaigns@1", "list", params) as ReturnType<CampaignsClient["list"]>,
    on: (event, callback) =>
      subscribe(bridge, "campaigns@1", event, (payload) => {
        if (payload === null) callback(payload);
      }),
  };
  return Object.freeze(group);
}

function subscribe(
  bridge: UniversalHostBridge,
  id: CapabilityId,
  event: string,
  callback: (payload: unknown) => void,
): () => void {
  try {
    const unsubscribe = bridge.subscribe(id, event, callback);
    return () => {
      try {
        unsubscribe();
      } catch {
        // fail-open: unsubscribing never fails from the product's point of view.
      }
    };
  } catch {
    return () => {};
  }
}
