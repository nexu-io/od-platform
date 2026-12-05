// Beta, a product for the shell's browser tests only: plain ES modules, no build step. It has
// its own React root and router (basename `ctx.basePath`) and uses chrome@1 through the SDK.
import "./app.css";
import { connectShell } from "@opendesignai/shell-sdk";
import { createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Outlet, RouterProvider, useOutletContext } from "react-router";

/** @type {import("@opendesignai/contracts").ProductMount} */
export async function mount(el, ctx) {
  const sdk = await connectShell(ctx.bridge);
  const offEvents = startEventPeer(ctx);
  const router = createBrowserRouter(
    [
      {
        path: "/",
        element: h(Layout, { sdk }),
        children: [
          { index: true, element: h(Page, { title: "Beta home" }) },
          { path: "settings", element: h(Page, { title: "Beta settings" }) },
          { path: "*", element: h(Page, { title: "Beta has no page here" }) },
        ],
      },
    ],
    { basename: ctx.basePath },
  );
  const stopWatching = reportForeignUrls(router, ctx.basePath);
  const root = createRoot(el);
  root.render(h(RouterProvider, { router }));
  console.log("[beta] mounted");
  return {
    unmount() {
      root.unmount();
      stopWatching();
      router.dispose();
      offEvents?.();
      console.log("[beta] unmounted");
    },
  };
}

/**
 * Test signal: the shell must never let this router see a URL outside the base path, where it
 * would render nothing. Logs `[beta] router saw <path>` when it does.
 *
 * @param {{ state: { location: { pathname: string } }, subscribe(fn: (state: { location: { pathname: string } }) => void): () => void }} router
 * @param {string} basePath
 */
function reportForeignUrls(router, basePath) {
  const check = (/** @type {string} */ path) => {
    if (path !== basePath && !path.startsWith(`${basePath}/`)) {
      console.log(`[beta] router saw ${path}`);
    }
  };
  check(router.state.location.pathname);
  return router.subscribe((state) => check(state.location.pathname));
}

function Layout({ sdk }) {
  return h(
    "div",
    { className: "beta-page", "data-testid": "beta-layout" },
    h(
      "nav",
      { "aria-label": "Beta" },
      h(Link, { to: "/", className: "beta-link" }, "Beta home"),
      " · ",
      h(Link, { to: "/settings", className: "beta-link" }, "Beta settings"),
      " · ",
      h(
        "button",
        {
          type: "button",
          "data-testid": "beta-open-alpha",
          className: "beta-link",
          onClick: () => void sdk.chrome.navigate({ to: "/alpha/explore" }),
        },
        "Open Alpha explore",
      ),
      h(
        "button",
        {
          type: "button",
          onClick: () => void sdk.chrome.navigate({ to: "/alpha?mountDelay=5000" }),
        },
        "Open Alpha with a delayed mount",
      ),
    ),
    h(Outlet, { context: sdk }),
  );
}

function Page({ title }) {
  const sdk = useOutletContext();
  useEffect(() => {
    void sdk.chrome.setTitle({ title: `Beta · ${title}` });
  }, [sdk, title]);
  return h("h1", { className: "beta-title", "data-testid": "beta-title" }, title);
}

/** @param {import("@opendesignai/contracts").MountContext} ctx */
function startEventPeer({ bridge }) {
  if (!new URLSearchParams(location.search).has("eventPeer")) return;
  const off = bridge.subscribe("events@1", "alpha:pong", (payload) => {
    console.log("[beta] received pong", JSON.stringify(payload));
  });
  void (async () => {
    await bridge.invoke("events@1", "publish", {
      topic: "beta:ping",
      payload: { id: "round-trip" },
    });
    const denied = await bridge.invoke("events@1", "publish", {
      topic: "alpha:pong",
      payload: "forged",
    });
    if (!denied.ok) console.log("[beta] publication denied", denied.error.code);
    await bridge.invoke("events@1", "publish", { topic: "beta:done" });
  })();
  return off;
}
