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
import { createLeavePrompt, LeaveDialog } from "./LeaveDialog.tsx";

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
    languages: ["en"],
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

describe("the leave dialog", () => {
  it("settles the leave prompt when the dialog closes without cancel", async () => {
    const prompt = createLeavePrompt();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const pending = prompt.ask("Unsaved changes");
      await act(() => root.render(<LeaveDialog prompt={prompt} />));
      const dialog = container.querySelector("dialog")!;
      expect(dialog.open).toBe(true);

      await act(() => dialog.close());

      await expect(Promise.race([pending, Promise.resolve("pending")])).resolves.toBe(false);
      expect(prompt.getSnapshot()).toBeNull();
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });

  it("settles the previous leave prompt when a new one takes its place", async () => {
    const prompt = createLeavePrompt();
    const previous = prompt.ask("First request");
    const next = prompt.ask("Second request");

    await expect(Promise.race([previous, Promise.resolve("pending")])).resolves.toBe(false);
    expect(prompt.getSnapshot()?.message).toBe("Second request");
    prompt.answer(true);
    await expect(next).resolves.toBe(true);
  });
});

describe("the shell frame", () => {
  it("handles a thrown product route with its errorElement and keeps the frame usable", async () => {
    const { container, shell, render, router, dispose } = setup("/broken");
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
      await act(async () => {
        await shell.i18n.setLocale({ locale: "de" });
        await shell.i18n.loadMessages();
      });
      expect(container.querySelector("[data-testid=route-error] h1")?.textContent).toBe(
        "Diese Seite konnte nicht geöffnet werden",
      );
      expect(container.querySelector("header")).not.toBeNull();
      await act(() => router.navigate("/alpha"));
      expect(container.querySelector("[data-testid=route-error]")).toBeNull();
      expect(container.querySelector('[role="main"] h1')?.textContent).toBe("Product");
    } finally {
      await act(() => shell.i18n.setLocale({ locale: "en" }));
      await dispose();
    }
  });

  it("shows active project updates for the mounted product in the breadcrumb", async () => {
    const { container, shell, render, dispose } = setup("/alpha");
    const update = (project: ProjectRef) => act(() => shell.projects.setActive("alpha", project));
    const current = () =>
      container.querySelector('nav[aria-label="Breadcrumb"] [aria-current=page]')?.textContent;
    let unregister: (() => void) | undefined;
    try {
      await render();
      expect(current()).toBe("alpha");
      await update({ id: "p_1", title: "Storyboard" });
      expect(current()).toBe("alpha");
      await act(() => {
        unregister = shell.sessions.register("alpha", {
          emit: () => 0,
          disposed: Promise.resolve(),
        });
      });
      expect(current()).toBe("Storyboard");
      await update({ id: "p_2" });
      expect(current()).toBe("p_2");
      await update({ id: "p_3", title: "  " });
      expect(current()).toBe("p_3");
      await act(() => shell.projects.clear("alpha"));
      expect(current()).toBe("alpha");
      await update({ id: "p_4", title: "Draft" });
      expect(current()).toBe("Draft");
      await act(() => unregister?.());
      expect(current()).toBe("alpha");
    } finally {
      await dispose();
      unregister?.();
    }
  });
});
