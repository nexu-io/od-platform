import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkProduct } from "./check-product.ts";

async function inRealm(test: (view: Window) => Promise<void>) {
  const view = new Window({ url: "http://localhost/demo" });
  try {
    await test(view);
  } finally {
    await view.happyDOM.close();
  }
}

function check(view: Window, register: () => void) {
  return checkProduct({
    document: view.document as unknown as Document,
    manifest: {
      specVersion: "1",
      name: "demo",
      version: "1.0.0",
      od: { kind: "product", capabilities: [] },
    },
    mount(element) {
      register();
      element.textContent = "mounted";
      return { unmount: () => element.replaceChildren() };
    },
  });
}

it("keeps one shared editor listener working across mounts and warns only once", async () => {
  await inRealm(async (view) => {
    const listener = vi.fn<() => void>();
    let installed = false;
    const register = () => {
      if (!installed) view.addEventListener("textInput", listener, true);
      installed = true;
      view.dispatchEvent(new view.Event("textInput"));
    };
    const report = await check(view, register);
    expect(report.ok).toBe(true);
    expect(report.runtimeChecks?.filter(({ severity }) => severity === "warning")).toEqual([
      expect.objectContaining({
        id: "unmount.releases-listeners",
        details: ["window: textInput (capture)"],
      }),
    ]);
    expect(listener).toHaveBeenCalledTimes(2);
    const again = await check(view, register);
    expect(again.ok).toBe(true);
    expect(again.runtimeChecks?.some(({ severity }) => severity === "warning")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(4);
    (view as unknown as EventTarget).removeEventListener("textInput", listener, true);
    view.dispatchEvent(new view.Event("textInput"));
    expect(listener).toHaveBeenCalledTimes(4);
  });
});

it("deduplicates the same editor callback when each mount registers it again", async () => {
  await inRealm(async (view) => {
    const listener = vi.fn<() => void>();
    const report = await check(view, () => {
      view.addEventListener("textInput", listener, true);
      view.dispatchEvent(new view.Event("textInput"));
    });
    expect(report.ok).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

it("counts only active captures after removal, re-registration and abort", async () => {
  await inRealm(async (view) => {
    const target = view as unknown as EventTarget;
    const listener = vi.fn<() => void>();
    let installed = false;
    const report = await check(view, () => {
      if (!installed) {
        const controller = new AbortController();
        target.addEventListener("textInput", () => {}, {
          capture: true,
          signal: controller.signal,
        });
        controller.abort();
        target.addEventListener("textInput", listener, true);
        target.removeEventListener("textInput", listener, true);
        target.addEventListener("textInput", listener, true);
        installed = true;
      }
      view.dispatchEvent(new view.Event("textInput"));
    });
    expect(report.ok).toBe(true);
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({ id: "unmount.releases-listeners", severity: "warning" }),
    );
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

it("fails a new capture listener on remount", async () => {
  await inRealm(async (view) => {
    const report = await check(view, () =>
      view.addEventListener("textInput", () => {}, { capture: true }),
    );
    expect(report.ok).toBe(false);
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "mount.remount",
        status: "fail",
        details: expect.arrayContaining(["window: textInput (capture)"]),
      }),
    );
  });
});

it("fails a different listener left alongside the shared editor listener", async () => {
  await inRealm(async (view) => {
    const report = await check(view, () => {
      view.addEventListener("textInput", () => {}, true);
      view.addEventListener("resize", () => {});
    });
    expect(report.ok).toBe(false);
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "unmount.releases-listeners",
        severity: "error",
        details: ["window: resize"],
      }),
    );
  });
});

it("does not reset the first mount allowance for a later check in the same realm", async () => {
  await inRealm(async (view) => {
    await check(view, () => {});
    const report = await check(view, () => view.addEventListener("textInput", () => {}, true));
    expect(report.ok).toBe(false);
  });
});

it.each([
  ["window", "textInput", false, 1],
  ["window", "input", true, 1],
  ["document", "textInput", true, 1],
  ["window", "textInput", true, 2],
] as const)("rejects %s %s capture=%s count=%i", async (target, type, capture, count) => {
  await inRealm(async (view) => {
    const report = await check(view, () => {
      for (let i = 0; i < count; i += 1) {
        const source = target === "window" ? view : view.document;
        source.addEventListener(type, () => {}, capture);
      }
    });
    expect(report.ok).toBe(false);
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "unmount.releases-listeners",
        status: "fail",
        severity: "error",
      }),
    );
  });
});
