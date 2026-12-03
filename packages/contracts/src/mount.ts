/**
 * The mount entry: the frozen signature every product app exports.
 *
 * Each product has one mount point. The shell routes `/<name>/*` to it, creates an element,
 * marks it with `data-od-product="<name>"`, and calls `mount(el, ctx)` with `ctx.basePath`
 * `/<name>`. The product renders inside `el` only, owns its React root and its router (with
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
 * How the shell is running. Products must treat a mode they do not know like `cloud`.
 *
 * - `cloud`: the hosted web app.
 * - `desktop`: inside the desktop thin shell.
 * - `embedded`: inside another host page (for example `?embed=1` or an Agent host).
 */
export type RuntimeMode = "cloud" | "desktop" | "embedded";

/** Runtime environment, fixed for the lifetime of one mount. */
export type RuntimeEnv = {
  mode: RuntimeMode;
  /** Feature switches decided by the shell. A key that is absent means "off". */
  features: Readonly<Record<string, boolean>>;
};

export interface MountContext {
  bridge: UniversalHostBridge;
  /**
   * Where the product is mounted: always `/<name>` (`productBasePath`), e.g. `/motion`. The
   * product's router uses it as its basename and handles every path below it. Navigation to
   * other products or shell pages goes through `chrome@1`.
   */
  basePath: string;
  /**
   * BCP 47 locale chosen by the shell. Products never negotiate the language themselves;
   * later changes arrive as the `i18n@1` `localeChanged` event.
   */
  locale: string;
  env: RuntimeEnv;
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

/** True for `/` and for `/a/b` style prefixes without a trailing slash. */
export function isBasePath(value: string): boolean {
  return BASE_PATH.test(value);
}
