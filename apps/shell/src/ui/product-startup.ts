import { flushSync } from "react-dom";
import { markStartup } from "../startup-timing.ts";

const startupMarker = "data-od-startup";
const pendingMarker = "data-od-product-pending";

function injectedStartup() {
  return document.querySelector<HTMLElement>(`body > [${startupMarker}]`);
}

export function hasInjectedStartup(product: string) {
  return injectedStartup()?.getAttribute(startupMarker) === product;
}

function discardStartup(startup: HTMLElement) {
  startup.remove();
  document.querySelector("style[data-od-startup-style]")?.remove();
}

export function preserveInjectedStartup(root: HTMLElement) {
  const startup = root.querySelector<HTMLElement>(`:scope > [${startupMarker}]`);
  if (!startup) return;
  root.before(startup);
  const observer = new MutationObserver(() => {
    const pending = root.querySelector(`[${pendingMarker}]`);
    if (pending?.getAttribute(pendingMarker) === startup.getAttribute(startupMarker)) return;
    discardStartup(startup);
    observer.disconnect();
  });
  observer.observe(root, { childList: true, subtree: true });
}

export function finishProductStartup(
  product: string,
  mountedContent: HTMLElement | undefined,
  present: () => boolean,
) {
  const startup = injectedStartup();
  if (startup?.getAttribute(startupMarker) !== product) {
    present();
    return;
  }
  const loadingContent = startup.querySelector<HTMLElement>("[data-od-startup-content]");
  const documentRoot = document.documentElement;
  const marker = "data-od-startup-transition";
  if (
    loadingContent &&
    mountedContent &&
    typeof document.startViewTransition === "function" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    documentRoot.setAttribute(marker, "");
    loadingContent.setAttribute(marker, "");
    markStartup("transition-start");
    const transition = document.startViewTransition(() => {
      if (!flushSync(present)) return;
      discardStartup(startup);
      markStartup("startup-overlay-removed");
      mountedContent.setAttribute(marker, "");
    });
    const cleanup = () => {
      markStartup("transition-finished");
      documentRoot.removeAttribute(marker);
      loadingContent.removeAttribute(marker);
      mountedContent.removeAttribute(marker);
    };
    void transition.ready
      .then(() => {
        markStartup("transition-ready");
      })
      .catch(() => {
        // fail-open: A skipped visual transition still runs the DOM update.
      });
    void transition.finished.then(cleanup, cleanup);
  } else if (flushSync(present)) {
    discardStartup(startup);
    markStartup("startup-overlay-removed");
  }
}
