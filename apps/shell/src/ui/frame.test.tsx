// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRef } from "@opendesignai/contracts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { createShellRouter } from "./routes.tsx";
import { ShellContext } from "./context.ts";

vi.mock("./ProductRoute.tsx", () => ({
  ProductRoute: ({ product }: { product: { name: string } }) => {
    if (product.name === "broken") throw new Error("test render failure");
    return <h1>Product</h1>;
  },
}));

function setup(path: string) {
  window.history.replaceState(null, "", path);
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry: { products: [{ name: "alpha" }, { name: "broken" }] },
    loaders: [],
    history,
    locale: "en",
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  const router = createShellRouter(shell);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (onError?: (error: unknown) => void) =>
    act(() =>
      root.render(
        <ShellContext value={shell}>
          <RouterProvider router={router} {...(onError && { onError })} />
        </ShellContext>,
      ),
    );
  const dispose = async () => {
    await act(() => root.unmount());
    router.dispose();
    history.dispose();
    container.remove();
    window.history.replaceState(null, "", "/");
  };
  return { container, shell, render, router, dispose };
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

describe("the shell frame", () => {
  it("handles a thrown product route with its errorElement and keeps the frame usable", async () => {
    const { container, render, router, dispose } = setup("/broken");
    const onError = vi.fn<(error: unknown) => void>();
    try {
      await render(onError);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "test render failure" }),
        expect.any(Object),
      );
      expect(container.querySelector("[data-testid=route-error] h1")?.textContent).toBe(
        "This page could not be opened",
      );
      expect(container.querySelector("header")).not.toBeNull();
      await act(() => router.navigate("/alpha"));
      expect(container.querySelector("[data-testid=route-error]")).toBeNull();
      expect(container.querySelector("main h1")?.textContent).toBe("Product");
    } finally {
      await dispose();
    }
  });

  it("shows updates from the active project store in the current breadcrumb", async () => {
    const { container, shell, render, dispose } = setup("/alpha");
    const unregister = shell.sessions.register("alpha", {
      emit: () => 0,
      disposed: Promise.resolve(),
    });
    let active: ProjectRef | null = null;
    const listeners = new Set<() => void>();
    shell.projects = {
      getActive: () => active,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const update = (project: ProjectRef | null) =>
      act(() => {
        active = project;
        for (const listener of listeners) listener();
      });
    const current = () =>
      container.querySelector('nav[aria-label="Breadcrumb"] [aria-current=page]')?.textContent;
    try {
      await render();
      expect(current()).toBe("alpha");
      await update({ id: "p_1", title: "Storyboard" });
      expect(current()).toBe("Storyboard");
      await update({ id: "p_2" });
      expect(current()).toBe("p_2");
      await update(null);
      expect(current()).toBe("alpha");
    } finally {
      unregister();
      await dispose();
    }
  });
});
