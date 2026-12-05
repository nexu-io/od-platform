/**
 * Alpha, a product for the shell's browser tests only: its own React root and router (basename
 * `ctx.basePath`), Tailwind CSS 4 without preflight, and `chrome@1` through the shell SDK.
 */
import "./app.css";
import type { MountContext, MountHandle } from "@opendesignai/contracts";
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider } from "@opendesignai/shell-sdk/react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { AlphaContext } from "./context.ts";
import { routes } from "./pages.tsx";

/** Test hook: `?mountDelay=<ms>` on the URL alpha is opened with makes `mount()` that slow. */
function mountDelay(): number {
  const value = Number(new URLSearchParams(window.location.search).get("mountDelay"));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 5_000) : 0;
}

export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const delay = mountDelay();
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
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
  const router = createBrowserRouter(routes, { basename: ctx.basePath });
  const stopWatching = reportForeignUrls(router, ctx.basePath);
  const root = createRoot(el);
  root.render(
    <ShellProvider context={context} sdk={sdk}>
      <AlphaContext value={{ sdk, ctx }}>
        <RouterProvider router={router} />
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
