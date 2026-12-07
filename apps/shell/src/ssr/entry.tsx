import { renderToReadableStream } from "react-dom/server";
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from "react-router";
import { packageProducts } from "virtual:od-products";
import { packageLoader } from "../products/sources.ts";
import { parsePublicRegistry } from "../registry.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { createLeavePrompt } from "../ui/LeaveDialog.tsx";
import { LoadingSkeleton, manifestSkeleton } from "../ui/LoadingSkeleton.tsx";
import { shellRoutes } from "../ui/routes.tsx";
import { ShellApp } from "../ui/ShellApp.tsx";
import { bootstrapId, type ShellBootstrap } from "./bootstrap.ts";
import { prepareProductStream, type ProductStreamOptions } from "./product-server.ts";
import { StreamContext } from "./slots.ts";
import { requestPreferences } from "./preferences.ts";

const root = '<div id="root"></div>';
const encoder = new TextEncoder();
const emptyStorage = {
  getItem: () => null,
  setItem() {},
  removeItem() {},
};

function requestHistory(href: string): HistoryCoordinator {
  return {
    href: () => href,
    subscribe: () => () => {},
    index: () => null,
    entryKey: () => "default",
    syncRouters() {},
    setPopHandler() {},
    whenRestored: () => Promise.resolve(true),
    dispose() {},
  };
}

export function createShellRenderer(
  html: string,
  rawRegistry: unknown,
  hydrate = true,
  productOptions?: ProductStreamOptions,
) {
  const registry = parsePublicRegistry(rawRegistry);
  const rootStart = html.indexOf(root);
  const module = /<script type="module"[^>]* src="(\/assets\/[\w.-]+\.js)"/.exec(html)?.[1];
  if (!registry || rootStart === -1 || !module)
    throw new Error("Invalid SSR shell build or registry");
  const loaders = [packageLoader(packageProducts)];
  const head = html
    .slice(0, rootStart)
    .replace("</head>", `<link rel="modulepreload" href="${module}"></head>`);
  const ending = html.slice(rootStart + root.length);
  const tail = encoder.encode("</div>" + ending);
  const moduleTag = new RegExp(
    `<script type="module"[^>]* src="${module.replaceAll(".", "\\.")}"[^>]*></script>\\s*`,
  );
  const streamTail = encoder.encode("</div>" + ending.replace(moduleTag, ""));

  return async (request: Request) => {
    const { pathname, search } = new URL(request.url);
    const href = pathname + search;
    const { locale, theme } = requestPreferences(request.headers, registry.defaultLocale);
    const leavePrompt = createLeavePrompt();
    const shell = createShell({
      registry,
      loaders,
      history: requestHistory(href),
      initialLocale: locale,
      serverRender: true,
      ask: leavePrompt.ask,
      setDocumentTitle() {},
      defaultTitle: "",
      storage: { open: () => emptyStorage },
    });
    await shell.i18n.loadMessages();

    const productStream =
      hydrate && productOptions
        ? prepareProductStream(shell.products, request, locale, productOptions)
        : undefined;
    const data: ShellBootstrap = {
      registry,
      document: {
        href,
        locale,
        theme,
        hydrate,
        ...(productStream && { stream: productStream.plan }),
      },
    };
    const state = JSON.stringify(data).replaceAll("<", "\\u003c");
    const prefix = (productStream ? head.replace(moduleTag, "") : head)
      .replace(/<html lang="[^"]+"/, `<html lang="${locale}" data-od-ssr`)
      .replace('data-theme="dark"', `data-theme="${theme}"`)
      .replace(
        'name="theme-color" content="#0c0d0e"',
        `name="theme-color" content="${theme === "light" ? "#f4f4f4" : "#0c0d0e"}"`,
      );
    const opening = encoder.encode(
      `${prefix}<script id="${bootstrapId}" type="application/json">${state}</script><div id="root">`,
    );

    const routes = shellRoutes(shell, true);
    const handler = createStaticHandler(routes);
    const context = await handler.query(request);
    if (context instanceof Response) return;
    const router = createStaticRouter(handler.dataRoutes, context);
    const product = shell.products.find(({ name }) => name === pathname.split("/")[1]);
    const skeleton = manifestSkeleton(product?.manifest);
    const contents = hydrate ? (
      <ShellApp shell={shell} theme={null} leavePrompt={leavePrompt} prototype hydrating>
        <StreamContext value={productStream?.context ?? null}>
          <StaticRouterProvider router={router} context={context} hydrate={false} />
        </StreamContext>
      </ShellApp>
    ) : skeleton ? (
      <LoadingSkeleton kind={skeleton} label="Loading…" />
    ) : null;
    const stream = await renderToReadableStream(contents, {
      signal: request.signal,
      ...(productStream && { bootstrapModules: [module] }),
      onError() {
        if (!request.signal.aborted) console.warn("od-platform shell: SSR render error");
      },
    });
    return stream.pipeThrough(
      new TransformStream({
        start(controller) {
          controller.enqueue(opening);
        },
        transform(chunk, controller) {
          productStream?.observe(chunk);
          controller.enqueue(chunk);
        },
        flush(controller) {
          productStream?.finish();
          controller.enqueue(productStream ? streamTail : tail);
        },
      }),
    );
  };
}
