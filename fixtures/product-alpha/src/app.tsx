/**
 * Alpha, a product for the shell's browser tests only: its own React root and router (basename
 * `ctx.basePath`), Tailwind CSS 4 without preflight, and `chrome@1` through the shell SDK.
 */
import "./app.css";
import { CHROME_HEADER_SLOTS, type MountContext, type MountHandle } from "@opendesignai/contracts";
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider } from "@opendesignai/shell-sdk/react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { AlphaContext } from "./context.ts";
import { routes } from "./pages.tsx";

/** Test hook: `?mountDelay=<ms>` on the URL alpha is opened with makes `mount()` that slow. */
function mountDelay(): number {
  const value = Number(new URLSearchParams(window.location.search).get("mountDelay"));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 15_000) : 0;
}

export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const delay = mountDelay();
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const params = new URLSearchParams(location.search);
  const bridge: MountContext["bridge"] = {
    ...ctx.bridge,
    invoke: async <T,>(...args: Parameters<MountContext["bridge"]["invoke"]>) => {
      const result = await ctx.bridge.invoke<T>(...args);
      const [capability, method] = args;
      if (capability === "chrome@1" && method === "confirmLeave" && result.ok) {
        console.log("[alpha] confirmed leave");
      }
      return result;
    },
  };
  const context = { ...ctx, bridge };
  const sdk = await connectShell(bridge);
  const eventPeer = startEventPeer(ctx);
  const router = createBrowserRouter(routes, { basename: ctx.basePath });
  const stopWatching = reportForeignUrls(router, ctx.basePath);
  const root = createRoot(el);
  const headerVariant = params.get("productHeader");
  const emptyMain = params.has("emptyMain");
  const content = emptyMain ? null : <RouterProvider router={router} />;
  root.render(
    <ShellProvider context={context} sdk={sdk}>
      <AlphaContext value={{ sdk, ctx }}>
        {headerVariant !== null ? (
          <>
            <header
              aria-label="Alpha header"
              className="alpha-header"
              {...{
                [CHROME_HEADER_SLOTS.variantAttribute]:
                  headerVariant === CHROME_HEADER_SLOTS.accountMenu ? headerVariant : undefined,
              }}
            >
              <div {...{ [CHROME_HEADER_SLOTS.attribute]: CHROME_HEADER_SLOTS.brand }} />
              <nav aria-label="Alpha creative navigation">Alpha tools</nav>
              <div {...{ [CHROME_HEADER_SLOTS.attribute]: CHROME_HEADER_SLOTS.actions }} />
            </header>
            <main>{content}</main>
          </>
        ) : emptyMain ? (
          <main />
        ) : (
          content
        )}
      </AlphaContext>
    </ShellProvider>,
  );
  console.log("[alpha] mounted");
  return {
    unmount() {
      root.unmount();
      stopWatching();
      // The router listens to popstate on window until it is disposed.
      router.dispose();
      console.log("[alpha] unmounted");
      return eventPeer?.();
    },
  };
}

/**
 * Test signal: the shell must never let alpha's router see a URL outside its base path, where
 * it would render nothing. Logs `[alpha] router saw <path>` when it does.
 */
function reportForeignUrls(router: ReturnType<typeof createBrowserRouter>, basePath: string) {
  const check = (path: string) => {
    if (path !== basePath && !path.startsWith(`${basePath}/`)) {
      console.log(`[alpha] router saw ${path}`);
    }
  };
  check(router.state.location.pathname);
  return router.subscribe((state) => check(state.location.pathname));
}

function startEventPeer({ bridge }: MountContext) {
  if (!new URLSearchParams(location.search).has("eventPeer")) return;
  const finished = Promise.withResolvers<void>();
  const offPing = bridge.subscribe("events@1", "beta:ping", (payload) => {
    console.log("[alpha] received ping", JSON.stringify(payload));
    void bridge.invoke("events@1", "publish", { topic: "alpha:pong", payload });
  });
  const offDone = bridge.subscribe("events@1", "beta:done", () => finished.resolve());
  return async () => {
    await finished.promise;
    offPing();
    offDone();
  };
}
