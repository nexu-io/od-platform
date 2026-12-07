import { isJsonSerializable, type ProductServerModule } from "@opendesignai/contracts";
import type { ComponentProps } from "react";
import { isLoadable, type ShellProduct } from "../products/catalog.ts";
import {
  loopbackRemote,
  type StreamContent,
  type StreamContext,
  type StreamPlan,
  type StreamSlot,
  type StreamView,
} from "./slots.ts";

export type ProductStreamOptions = {
  services: ReadonlyMap<string, string>;
  fetchPublic: (request: Request) => Promise<Response>;
  alphaRemote?: { server: string; client: string };
};

const maxStateBytes = 65_536;

function routeFor(product: ShellProduct, path: string) {
  const app = product.manifest?.od.app;
  if (
    !isLoadable(product) ||
    !product.source?.stream ||
    app?.server?.version !== "1" ||
    app.hydrate?.version !== "1"
  )
    return;
  return app.server.routes.find((route) => route.path === path);
}

export function prepareProductStream(
  products: ShellProduct[],
  request: Request,
  locale: string,
  options: ProductStreamOptions,
) {
  const started = performance.now();
  const { pathname, search } = new URL(request.url);
  const primary = products.find(
    ({ basePath }) => pathname === basePath || pathname.startsWith(basePath + "/"),
  );
  if (!primary || search || !routeFor(primary, pathname.slice(primary.basePath.length) || "/"))
    return;
  const slots: StreamSlot[] = [
    { name: primary.name, path: pathname.slice(primary.basePath.length) || "/" },
  ];
  const alpha = products.find(({ name }) => name === "alpha");
  if (pathname === "/motion/explore" && alpha && routeFor(alpha, "/explore"))
    slots.push({ name: alpha.name, path: "/explore" });

  const remote = options.alphaRemote;
  const alphaRemote =
    remote && loopbackRemote(remote.server) && loopbackRemote(remote.client) ? remote : undefined;
  const plan: StreamPlan = { slots, ...(alphaRemote && { alphaRemote: alphaRemote.client }) };
  const context: NonNullable<ComponentProps<typeof StreamContext.Provider>["value"]> = {
    href: pathname,
    active: true,
    locale,
    slots: slots.map((slot) => ({
      ...slot,
      read: serverSlot(
        products.find(({ name }) => name === slot.name)!,
        slot,
        {
          options,
          remote: slot.name === "alpha" ? alphaRemote?.server : undefined,
          locale,
          signal: request.signal,
        },
      ),
    })),
  };

  const pending = new Set(slots.map(({ name }) => name));
  const decoder = new TextDecoder();
  let tail = "";
  function report(name: string, status: string) {
    console.log(
      JSON.stringify({
        event: "od_ssr_boundary",
        product: name,
        status,
        durationMs: Math.round(performance.now() - started),
      }),
    );
  }
  return {
    plan,
    context,
    observe(chunk: Uint8Array) {
      const html = tail + decoder.decode(chunk, { stream: true });
      for (const match of html.matchAll(/data-od-ssr-result="(ready|fallback):([a-z0-9-]+)"/gu)) {
        if (match[2] && match[1] && pending.delete(match[2])) report(match[2], match[1]);
      }
      tail = html.slice(-110);
    },
    finish() {
      for (const name of pending) report(name, "render-error");
    },
  };
}

function serverSlot(
  product: ShellProduct,
  slot: StreamSlot,
  config: {
    options: ProductStreamOptions;
    remote: string | undefined;
    locale: string;
    signal: AbortSignal;
  },
) {
  const route = routeFor(product, slot.path)!;
  const deadline = AbortSignal.timeout(route.timeoutMs);
  const signal = AbortSignal.any([config.signal, deadline]);
  const entry = product.manifest?.od.app?.server;
  const source = product.source?.stream;
  let result: StreamContent | null = null;
  const promise = resolveContent().then((value) => {
    result = value;
  });
  async function resolveContent() {
    try {
      return await loadContent();
    } catch {
      // fail-open: the streamed skeleton preserves access through the client mount.
      return null;
    }
  }
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  return () => {
    if (!settled) throw promise;
    return result;
  };

  async function loadContent(): Promise<StreamContent> {
    let stop: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      const abort = () => reject(signal.reason);
      stop = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      return await Promise.race([aborted, renderData()]);
    } finally {
      stop?.();
    }
  }

  async function renderData(): Promise<StreamContent> {
    const mod = await (config.remote && entry
      ? import("./federation-server.ts").then(({ loadAlphaServer }) =>
          loadAlphaServer(config.remote!, entry.expose),
        )
      : source?.expose === entry?.expose
        ? source?.load()
        : undefined);
    if (typeof mod !== "object" || mod === null) throw new Error("Missing product server entry");
    const { View, load } = mod as Partial<ProductServerModule<StreamView>>;
    if (typeof View !== "function" || typeof load !== "function")
      throw new Error("Invalid product server entry");
    signal.throwIfAborted();
    const data = await load({
      signal,
      locale: config.locale,
      path: slot.path,
      fetchData(name, query) {
        if (!route.data || !Object.hasOwn(route.data, name))
          throw new Error("Undeclared dependency");
        return readPublicData(
          config.options.fetchPublic,
          config.options.services.get(slot.name),
          route.data[name],
          query,
          config.locale,
          signal,
        );
      },
    });
    if (!isJsonSerializable(data)) throw new Error("Invalid product data");
    const json = JSON.stringify(data).replaceAll("<", "\\u003c");
    if (new TextEncoder().encode(json).length > maxStateBytes)
      throw new Error("Product state is too large");
    return { View, data: JSON.parse(json) as StreamContent["data"], json };
  }
}

async function readPublicData(
  fetchPublic: ProductStreamOptions["fetchPublic"],
  service: string | undefined,
  path: string | undefined,
  query: URLSearchParams | undefined,
  locale: string,
  signal: AbortSignal,
) {
  if (!service || !path) throw new Error("Missing product dependency");
  const target = new URL(service);
  target.pathname = target.pathname.replace(/\/+$/u, "") + path;
  if (query) target.search = query.toString();
  const reply = await fetchPublic(
    new Request(target, {
      signal,
      redirect: "error",
      headers: { Accept: "application/json", "Accept-Language": locale },
    }),
  );
  if (!reply.ok || !reply.body) throw new Error("Product dependency unavailable");
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let json = "";
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(json + decoder.decode()) as unknown;
      bytes += chunk.value.length;
      if (bytes > 256 * 1024) throw new Error("Product dependency is too large");
      json += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}
