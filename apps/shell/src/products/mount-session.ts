/**
 * One mount of one product (contract §1.2): creates the mount element, calls `mount(el, ctx)`
 * (sync or async), and takes everything down again. Disposal may come at any time, also while
 * `mount()` is still running (React StrictMode, fast switching): the handle is then unmounted
 * as soon as it arrives, however late, and the element is never reused. Disposal waits for the
 * handle at most `SETTLE_TIMEOUT_MS`, so a slow product does not hold up the leave; a handle
 * that arrives after that is unmounted then, once.
 */
import {
  PRODUCT_ROOT_ATTRIBUTE,
  type MountContext,
  type MountHandle,
  type ProductModule,
} from "@opendesignai/contracts";
import type { ProductBridge } from "../bridge/product-bridge.ts";
import { record } from "../diagnostics.ts";

/**
 * How long the shell waits for `mount()` or `unmount()` before it gives up on the product.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export const SETTLE_TIMEOUT_MS = 10_000;

export interface MountSessionOptions {
  product: string;
  module: ProductModule;
  context: MountContext;
  bridge: ProductBridge;
  onMounted?(): void;
  onError(error: unknown): void;
  settleTimeoutMs?: number;
  boundMount?: boolean;
  siteSidebar?: boolean;
}

export interface MountSession {
  element: HTMLElement;
  /** Unmounts and closes the bridge; resolves when done. Idempotent. */
  dispose(): Promise<void>;
}

export function startMount(container: HTMLElement, options: MountSessionOptions): MountSession {
  const { product, module, context, bridge } = options;
  const timeoutMs = options.settleTimeoutMs ?? SETTLE_TIMEOUT_MS;
  const element = container.ownerDocument.createElement("div");
  element.setAttribute(PRODUCT_ROOT_ATTRIBUTE, product);
  if (options.siteSidebar) element.setAttribute("data-od-site-sidebar", "true");
  element.className = "od-product-root";
  container.append(element);
  let disposed: Promise<void> | null = null;
  record({ type: "mount-start", product });

  const handle = (async (): Promise<MountHandle> => {
    const result: unknown = await module.mount(element, context);
    if (typeof (result as MountHandle | null)?.unmount !== "function") {
      throw new Error("mount() did not return { unmount() }");
    }
    return result as MountHandle;
  })();
  const mountDeadline = options.boundMount
    ? setTimeout(() => {
        const error = new Error(`mount() timed out after ${timeoutMs} ms`);
        disposed ??= dispose(true);
        record({ type: "mount-failed", product, detail: String(error) });
        options.onError(error);
      }, timeoutMs)
    : undefined;
  handle.then(
    () => {
      clearTimeout(mountDeadline);
      if (disposed) return;
      record({ type: "mounted", product });
      options.onMounted?.();
    },
    (error: unknown) => {
      clearTimeout(mountDeadline);
      // A failed mount has no unmount(): take down what it rendered and what it subscribed to.
      element.remove();
      element.replaceChildren();
      bridge.close();
      record({ type: "mount-failed", product, detail: String(error) });
      if (!disposed) options.onError(error);
    },
  );

  /** Calls `unmount()` once; never throws, gives up after the timeout. */
  const unmount = async (mounted: MountHandle) => {
    const result = await settle(
      Promise.resolve().then(() => mounted.unmount()),
      timeoutMs,
    );
    if (result === "timeout") console.error(`[od-shell] ${product}: unmount() timed out`);
  };

  /** The handle arrived after `dispose()` stopped waiting: unmount it now. */
  const unmountLate = async () => {
    // fail-open: a rejected mount() is reported and cleaned up by the failed-mount path above
    const late = await handle.catch(() => null);
    if (!late) return;
    await unmount(late);
    const leftoverNodes = element.childNodes.length;
    element.replaceChildren();
    record({ type: "unmounted-late", product, leftoverNodes });
  };

  const dispose = async (mountTimedOut = false) => {
    clearTimeout(mountDeadline);
    element.remove();
    const mounted = mountTimedOut ? "timeout" : await settle(handle, timeoutMs);
    if (mounted === "timeout") {
      console.error(
        `[od-shell] ${product}: mount() did not settle within ${timeoutMs} ms; it is unmounted when it does`,
      );
      void unmountLate();
    } else if (mounted) {
      await unmount(mounted);
    }
    const leftoverNodes = element.childNodes.length;
    const leakedSubscriptions = bridge.close();
    if (leftoverNodes > 0 || leakedSubscriptions > 0) {
      console.warn(
        `[od-shell] ${product} left ${leftoverNodes} node(s) in its root and ${leakedSubscriptions} subscription(s) after unmount()`,
      );
    }
    element.replaceChildren();
    record({ type: "unmounted", product, leftoverNodes, leakedSubscriptions });
  };

  return {
    element,
    dispose() {
      disposed ??= dispose();
      return disposed;
    },
  };
}

/** The promise's value, null when it rejects, or "timeout". Never rejects. */
async function settle<T>(promise: Promise<T>, ms: number): Promise<T | null | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([
      promise.catch((error: unknown) => {
        console.error("[od-shell]", error);
        return null;
      }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
