/**
 * The mount entry: the frozen signature every product app exports.
 *
 * Each product has one mount point. The shell routes the subtree from `productBasePath(name)` to it, creates an element,
 * marks it with `data-od-product="<name>"`, and calls `mount(el, ctx)` with `ctx.basePath`
 * set to that base path. The product renders inside `el` only, owns its React root and its router (with
 * `ctx.basePath` as the basename), and reaches everything else through `ctx.bridge`.
 */
import type { UniversalHostBridge } from "./bridge.ts";

/** Attribute the shell sets on the mount element; product styles scope themselves to it. */
export const PRODUCT_ROOT_ATTRIBUTE = "data-od-product";

/**
 * Mount entry versions this package implements (`od.app.mount.version`). Version 1 is the
 * `mount(el, ctx)` signature below. A host does not load a product whose version it lacks.
 */
export const MOUNT_ENTRY_VERSIONS: readonly string[] = ["1"];

/**
 * Where the shell presents the cloud web app. The backend is the cloud in every mode; how it
 * differs (a diskless service, a local development backend) is a feature switch, not a mode.
 * Products must treat a mode they do not know like `web`.
 *
 * - `web`: in a browser tab.
 * - `desktop`: inside the desktop app.
 * - `embedded`: in an iframe of another host, such as an external Agent.
 */
export type RuntimeMode = "web" | "desktop" | "embedded";

/** Runtime environment, fixed for the lifetime of one mount. */
export type RuntimeEnv = {
  mode: RuntimeMode;
  /**
   * Feature switches decided by the shell, backend differences included. A key that is absent
   * means "off". The platform defines no keys; the product that reads one names it.
   */
  features: Readonly<Record<string, boolean>>;
};

export interface MountContext {
  bridge: UniversalHostBridge;
  /**
   * Where the product is mounted, e.g. `/motion`, `/studios/game` or `/studio/game`. The
   * product's router uses it as its basename and handles every path below it. Navigation to
   * other products or shell pages goes through `chrome@1`.
   */
  basePath: string;
  /** Hosts can override the product API prefix. Older hosts leave the product default in effect. */
  apiPrefix?: string;
  /**
   * BCP 47 locale chosen by the shell. Products never negotiate the language themselves;
   * later changes arrive as the `i18n@1` `localeChanged` event.
   */
  locale: string;
  env: RuntimeEnv;
  onSessionConfirmed?(listener: () => void): () => void;
}

export interface MountHandle {
  /** Removes everything the product rendered and releases its subscriptions. */
  unmount(): void | Promise<void>;
}

export type ProductMount = (
  el: HTMLElement,
  ctx: MountContext,
) => MountHandle | Promise<MountHandle>;

/** What a product's entry module exports. */
export interface ProductModule {
  mount: ProductMount;
}

const BASE_PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/;

/**
 * True for `/` and for `/a/b` style prefixes without a trailing slash. Dot segments (`.`, `..`)
 * are refused: a browser resolves them away, so `/a/../b` would not be the prefix it looks like.
 */
export function isBasePath(value: string): boolean {
  return (
    BASE_PATH.test(value) &&
    value.split("/").every((segment) => segment !== "." && segment !== "..")
  );
}
