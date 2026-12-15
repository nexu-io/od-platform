import { checkProduct } from "@opendesignai/contracts/testing";
import type { ProductModule, ProductManifest } from "@opendesignai/contracts";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { createOfflineWindow } from "./offline-window.ts";
import type { RouteReport } from "./route-worker.ts";

async function mountRoute(
  manifest: ProductManifest,
  entry: string,
  route: string,
): Promise<RouteReport> {
  const { window, diagnostics } = createOfflineWindow(route);
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  const properties = [
    "window",
    "fetch",
    "Request",
    "Response",
    "Headers",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "document",
    "navigator",
    "location",
    "history",
    "HTMLElement",
    "Document",
    "DocumentFragment",
    "Text",
    "localStorage",
    "sessionStorage",
    "customElements",
    "Element",
    "Node",
    "HTMLStyleElement",
    "Event",
    "EventTarget",
    "CustomEvent",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const;
  for (const key of properties) {
    const value = key === "window" ? window : window[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        typeof value === "function" && /^[a-z]/.test(key)
          ? Reflect.apply(Function.prototype.bind, value, [window])
          : value,
    });
  }
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
      return next(url, context);
    },
  });
  try {
    const report = await checkProduct({
      manifest,
      load: () => import(pathToFileURL(entry).href) as Promise<ProductModule>,
    });
    const checks = [...report.checks, ...(report.runtimeChecks ?? [])];
    return {
      route,
      diagnostics,
      ok:
        report.ok && !checks.some(({ id, status }) => id === "globals.styles" && status !== "pass"),
      checks: checks.map(({ id, status, severity, message }) => ({
        id,
        status,
        severity,
        ...(severity === "warning" && { message }),
      })),
    };
  } finally {
    hooks.deregister();
    for (const key of properties) {
      const descriptor = globals[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await window.happyDOM.close();
  }
}

const { manifest, entry, route } = workerData as {
  manifest: ProductManifest;
  entry: string;
  route: string;
};
parentPort?.postMessage(await mountRoute(manifest, entry, route), []);
