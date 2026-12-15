import { checkProduct } from "@opendesignai/contracts/testing";
import type { ProductModule, ProductManifest } from "@opendesignai/contracts";
import { Window } from "happy-dom";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

async function mountRoute(manifest: ProductManifest, entry: string, route: string) {
  const diagnostics: { severity: "info"; method: string; url: string }[] = [];
  function offlineResponse({ method, url }: { method: string; url: string }) {
    const target = new URL(url);
    diagnostics.push({
      severity: "info",
      method,
      url: target.origin === "null" ? target.protocol : target.origin + target.pathname,
    });
    return {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "X-OD-App-Check": "offline" },
    };
  }
  const window = new Window({
    url: "http://localhost" + route,
    settings: {
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ request, window: view }) =>
            new view.Response(null, offlineResponse(request)),
          beforeSyncRequest({ request, window: view }) {
            const response = offlineResponse(request);
            return {
              ...response,
              headers: new view.Headers(response.headers),
              ok: false,
              redirected: false,
              url: request.url,
              body: Buffer.alloc(0),
            };
          },
        },
      },
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  // happy-dom ignores init overrides when fetch receives a Request.
  const fetch = window.fetch.bind(window);
  window.fetch = (input, init) =>
    input instanceof window.Request && init
      ? fetch(new window.Request(input, init))
      : fetch(input, init);
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  const properties = [
    "window",
    "fetch",
    "Request",
    "Response",
    "Headers",
    "XMLHttpRequest",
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
