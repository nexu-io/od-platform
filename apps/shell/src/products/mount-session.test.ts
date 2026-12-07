// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MountContext, MountHandle, ProductModule } from "@opendesignai/contracts";
import { chromeProvider } from "../bridge/chrome.ts";
import { createProductBridge, type ProductBridge } from "../bridge/product-bridge.ts";
import { record, type ShellEvent } from "../diagnostics.ts";
import { SETTLE_TIMEOUT_MS, startMount, type MountSessionOptions } from "./mount-session.ts";

vi.mock("../diagnostics.ts", () => ({ record: vi.fn<(event: ShellEvent) => void>() }));

function bridgeFor(product: string): ProductBridge {
  return createProductBridge(product, [
    chromeProvider({ navigate() {}, back() {}, setTitle() {}, setLeaveGuard() {} }),
  ]);
}

function options(module: ProductModule) {
  const bridge = bridgeFor("alpha");
  const context: MountContext = {
    bridge: bridge.bridge,
    basePath: "/alpha",
    locale: "en",
    env: { mode: "web", features: {} },
  };
  return {
    product: "alpha",
    module,
    context,
    bridge,
    onMounted: vi.fn<() => void>(),
    onError: vi.fn<(error: unknown) => void>(),
  } satisfies MountSessionOptions;
}

/** A product that renders a paragraph and subscribes to `leaveRequested`. */
function renders(text: string): ProductModule {
  return {
    mount(el, ctx) {
      const p = el.ownerDocument.createElement("p");
      p.textContent = text;
      el.append(p);
      const off = ctx.bridge.subscribe("chrome@1", "leaveRequested", () => {});
      return {
        unmount() {
          off();
          el.replaceChildren();
        },
      };
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(record).mockClear();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("startMount", () => {
  it("mounts into its own element and leaves nothing behind", async () => {
    const warn = vi.spyOn(console, "warn");
    const opts = options(renders("alpha home"));
    const session = startMount(document.body, opts);
    expect(session.element.getAttribute("data-od-product")).toBe("alpha");
    expect(session.element.className).toBe("od-product-root");
    await vi.waitFor(() => expect(opts.onMounted).toHaveBeenCalledOnce());
    expect(document.body.textContent).toBe("alpha home");
    expect(opts.bridge.activeSubscriptions()).toBe(1);

    await session.dispose();
    expect(document.body.childNodes).toHaveLength(0);
    expect(opts.bridge.activeSubscriptions()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(opts.onError).not.toHaveBeenCalled();
  });

  it("unmounts a mount that settles after the session was disposed", async () => {
    const pending = Promise.withResolvers<MountHandle>();
    const unmount = vi.fn<() => void>();
    const opts = options({ mount: () => pending.promise });
    const session = startMount(document.body, opts);
    const disposed = session.dispose();
    expect(session.element.isConnected).toBe(false);
    pending.resolve({ unmount });
    await disposed;
    expect(unmount).toHaveBeenCalledOnce();
    expect(opts.onMounted).not.toHaveBeenCalled();
    await expect(session.dispose()).resolves.toBeUndefined();
    expect(unmount).toHaveBeenCalledOnce();
  });

  it("reports a stalled mount and disposes its eventual handle exactly once", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const pending = Promise.withResolvers<MountHandle>();
    const unmount = vi.fn<() => void>();
    const opts = options({
      mount(element, { bridge }) {
        element.append("starting");
        bridge.subscribe("chrome@1", "leaveRequested", () => {});
        return pending.promise;
      },
    });
    const session = startMount(document.body, { ...opts, boundMount: true });
    expect(opts.bridge.activeSubscriptions()).toBe(1);

    await vi.advanceTimersByTimeAsync(SETTLE_TIMEOUT_MS);
    expect(opts.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("mount() timed out"),
      }),
    );
    expect(session.element.isConnected).toBe(false);
    expect(opts.bridge.activeSubscriptions()).toBe(0);

    await session.dispose();
    expect(unmount).not.toHaveBeenCalled();
    pending.resolve({ unmount });
    await vi.advanceTimersByTimeAsync(0);
    expect(unmount).toHaveBeenCalledOnce();
    expect(opts.onMounted).not.toHaveBeenCalled();
  });

  it("unmounts, once, a mount that settles after the shell stopped waiting for it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const pending = Promise.withResolvers<MountHandle>();
    const unmount = vi.fn<() => void>();
    const opts = { ...options({ mount: () => pending.promise }), settleTimeoutMs: 20 };
    const session = startMount(document.body, opts);
    // The leave does not wait longer than the timeout…
    await session.dispose();
    expect(opts.bridge.activeSubscriptions()).toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("mount() did not settle"));
    const late = await opts.context.bridge.invoke("chrome@1", "setTitle", { title: "x" });
    expect(late).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });

    // …and the handle that arrives afterwards is still unmounted, exactly once.
    pending.resolve({ unmount });
    await vi.waitFor(() => expect(unmount).toHaveBeenCalledOnce());
    await session.dispose();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unmount).toHaveBeenCalledOnce();
    expect(opts.onMounted).not.toHaveBeenCalled();
    expect(vi.mocked(record).mock.calls.map(([event]) => event.type)).toEqual([
      "mount-start",
      "unmounted",
      "unmounted-late",
    ]);
  });

  it("survives a late mount whose unmount() throws or never settles", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const unmount of [
      () => {
        throw new Error("unmount failed on purpose");
      },
      () => new Promise<void>(() => {}),
    ]) {
      vi.mocked(record).mockClear();
      const pending = Promise.withResolvers<MountHandle>();
      const opts = { ...options({ mount: () => pending.promise }), settleTimeoutMs: 20 };
      const session = startMount(document.body, opts);
      await session.dispose();
      pending.resolve({ unmount });
      await vi.waitFor(() =>
        expect(vi.mocked(record).mock.calls.map(([event]) => event.type)).toContain(
          "unmounted-late",
        ),
      );
    }
    expect(error).toHaveBeenCalledWith("[od-shell]", expect.any(Error));
    expect(error).toHaveBeenCalledWith("[od-shell] alpha: unmount() timed out");
  });

  it("takes down what a failed mount rendered and closes its bridge", async () => {
    const opts = options({
      mount(el, ctx) {
        el.append("starting");
        ctx.bridge.subscribe("chrome@1", "leaveRequested", () => {});
        throw new Error("failed on purpose");
      },
    });
    const session = startMount(document.body, opts);
    await vi.waitFor(() => expect(opts.onError).toHaveBeenCalledOnce());
    expect(String(opts.onError.mock.calls[0]?.[0])).toContain("failed on purpose");
    expect(document.body.childNodes).toHaveLength(0);
    expect(session.element.childNodes).toHaveLength(0);
    expect(opts.bridge.activeSubscriptions()).toBe(0);
    const late = await opts.context.bridge.invoke("chrome@1", "setTitle", { title: "x" });
    expect(late).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  });

  it("refuses a mount() that returns no handle", async () => {
    const opts = options({ mount: () => ({}) as MountHandle });
    startMount(document.body, opts);
    await vi.waitFor(() => expect(opts.onError).toHaveBeenCalledOnce());
    expect(String(opts.onError.mock.calls[0]?.[0])).toContain("did not return { unmount() }");
  });

  it("reports nodes and subscriptions a product leaves behind, then releases them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const opts = options({
      mount(el, ctx) {
        el.append("left behind");
        ctx.bridge.subscribe("chrome@1", "leaveRequested", () => {});
        return { unmount() {} };
      },
    });
    const session = startMount(document.body, opts);
    await vi.waitFor(() => expect(opts.onMounted).toHaveBeenCalled());
    await session.dispose();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("left 1 node(s) in its root and 1 subscription(s)"),
    );
    expect(session.element.childNodes).toHaveLength(0);
    expect(opts.bridge.activeSubscriptions()).toBe(0);
  });

  it("gives up on an unmount() that never settles", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const opts = options({ mount: () => ({ unmount: () => new Promise<void>(() => {}) }) });
    const session = startMount(document.body, opts);
    await vi.advanceTimersByTimeAsync(0);
    const disposed = session.dispose();
    await vi.advanceTimersByTimeAsync(SETTLE_TIMEOUT_MS);
    await disposed;
    expect(error).toHaveBeenCalledWith("[od-shell] alpha: unmount() timed out");
  });
});
