import { flushSync } from "react-dom";

const startupMarker = "data-od-startup";
const pendingMarker = "data-od-product-pending";

function injectedStartup() {
  return document.querySelector<HTMLElement>(`body > [${startupMarker}]`);
}

export function hasInjectedStartup(product: string) {
  return injectedStartup()?.getAttribute(startupMarker) === product;
}

export function preserveInjectedStartup(root: HTMLElement) {
  const startup = root.querySelector<HTMLElement>(`:scope > [${startupMarker}]`);
  if (!startup) return;
  root.before(startup);
  const observer = new MutationObserver(() => {
    const pending = root.querySelector(`[${pendingMarker}]`);
    if (pending?.getAttribute(pendingMarker) === startup.getAttribute(startupMarker)) return;
    startup.remove();
    observer.disconnect();
  });
  observer.observe(root, { childList: true, subtree: true });
}

export function finishProductStartup(product: string, present: () => boolean) {
  const startup = injectedStartup();
  if (startup?.getAttribute(startupMarker) !== product) {
    present();
    return;
  }
  const update = () => {
    if (flushSync(present)) startup.remove();
  };
  if (
    typeof document.startViewTransition === "function" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    const transition = document.startViewTransition(update);
    void transition.ready.catch(() => {
      // fail-open: A skipped visual transition still runs the DOM update.
    });
  } else {
    update();
  }
}
