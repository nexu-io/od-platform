// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  connectProductHeader,
  type ProductHeaderContext,
  type SetProductHeader,
} from "./product-header.ts";

it("uses one visible header and follows changes to the product's main landmark", async () => {
  const root = document.createElement("div");
  root.innerHTML = `
    <header>
      <div data-od-header-slot="brand"></div>
      <div data-od-header-slot="actions"></div>
    </header>
    <section data-od-content><main aria-hidden="true"></main><main data-test-main></main></section>
  `;
  document.body.append(root);
  const header = root.querySelector("header")!;
  const actions = header.querySelector<HTMLElement>('[data-od-header-slot="actions"]')!;
  const fallback = root.querySelector<HTMLElement>("[data-od-content]")!;
  const main = fallback.querySelector<HTMLElement>("[data-test-main]")!;
  root.setAttribute("inert", "");
  header.setAttribute("aria-hidden", "true");
  const state: { header: ProductHeaderContext["header"] } = { header: null };
  const setHeader: SetProductHeader = (change) => {
    state.header = typeof change === "function" ? change(state.header) : change;
  };
  const disconnect = connectProductHeader(root, "fixture", "mount", setHeader);
  const expectMain = async (expected: HTMLElement | undefined) =>
    vi.waitFor(() => expect(state.header?.main).toBe(expected));
  try {
    expect(state.header?.main).toBe(main);
    root.removeAttribute("inert");
    header.removeAttribute("aria-hidden");
    main.setAttribute("role", "none");
    await expectMain(fallback);
    expect(fallback.getAttribute("role")).toBe("main");

    main.removeAttribute("role");
    await expectMain(main);
    main.setAttribute("aria-hidden", "true");
    await expectMain(fallback);
    main.removeAttribute("aria-hidden");
    await expectMain(main);
    expect(fallback.hasAttribute("role")).toBe(false);

    actions.setAttribute("hidden", "");
    await expectMain(undefined);
    actions.removeAttribute("hidden");
    await expectMain(main);

    const integrated = state.header;
    root.setAttribute("inert", "");
    header.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.header).toBe(integrated);
    root.removeAttribute("inert");
    header.removeAttribute("aria-hidden");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.header).toBe(integrated);

    actions.remove();
    await expectMain(undefined);
    header.append(actions);
    await expectMain(main);
  } finally {
    disconnect();
    root.remove();
  }
  expect(state.header).toBeNull();
});

it("keeps the header and workspace when a portaled overlay isolates them separately", async () => {
  const root = document.createElement("div");
  root.innerHTML = `
    <div data-app>
      <header><div data-od-header-slot="brand"></div><div data-od-header-slot="actions"></div></header>
      <section data-od-content>Editor content</section>
    </div>
    <div role="dialog" hidden><main>Dialog content</main></div>
  `;
  document.body.append(root);
  const application = root.querySelector("[data-app]")!;
  const header = root.querySelector("header")!;
  const main = root.querySelector("[data-od-content]")!;
  const overlay = root.querySelector("[role=dialog]")!;
  const setHeader = vi.fn<SetProductHeader>();
  const disconnect = connectProductHeader(root, "fixture", "mount", setHeader);
  try {
    expect(setHeader).toHaveBeenCalledWith(expect.objectContaining({ main, fallback: false }));
    application.setAttribute("data-base-ui-inert", "");
    header.setAttribute("aria-hidden", "true");
    overlay.removeAttribute("hidden");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setHeader).toHaveBeenCalledOnce();
    expect(header.hasAttribute("data-od-header-fallback")).toBe(false);

    main.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setHeader).toHaveBeenCalledOnce();
    expect(main.getAttribute("role")).toBe("main");

    application.removeAttribute("data-base-ui-inert");
    overlay.setAttribute("hidden", "");
    main.removeAttribute("aria-hidden");
    await vi.waitFor(() =>
      expect(setHeader).toHaveBeenLastCalledWith(expect.objectContaining({ main, fallback: true })),
    );
    header.removeAttribute("aria-hidden");
    await vi.waitFor(() =>
      expect(setHeader).toHaveBeenLastCalledWith(
        expect.objectContaining({ main, fallback: false }),
      ),
    );
  } finally {
    disconnect();
    root.remove();
  }
});

it.each([false, true])(
  "waits for content before reporting ready (integrated header: %s)",
  async (withHeader) => {
    const root = document.createElement("div");
    document.body.append(root);
    if (withHeader) {
      root.innerHTML = `<header>
      <div data-od-header-slot="brand"></div><nav>Product tools</nav>
      <div data-od-header-slot="actions"></div>
    </header>`;
    }
    const onReady = vi.fn<() => void>();
    const disconnect = connectProductHeader(root, "fixture", "mount", vi.fn<SetProductHeader>(), {
      requireHeader: withHeader,
      onReady,
      onMainChange: vi.fn<(main: HTMLElement | null) => void>(),
    });
    try {
      expect(onReady).not.toHaveBeenCalled();
      const main = document.createElement("main");
      root.append(document.createElement("div"), document.createElement("section"), main);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onReady).not.toHaveBeenCalled();

      main.textContent = "Workspace content";
      await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
      main.append("More content");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onReady).toHaveBeenCalledOnce();
    } finally {
      disconnect();
      root.remove();
    }
  },
);
