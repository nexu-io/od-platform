// @vitest-environment happy-dom
import { expect, it } from "vitest";
import type { ProductMount } from "../mount.ts";
import { assertContract, checkProduct } from "./check-product.ts";

const manifest = {
  specVersion: "1",
  name: "motion",
  version: "1.0.0",
  od: { kind: "product", capabilities: [] },
};

function run(during: () => (() => void) | undefined) {
  const mount: ProductMount = (element) => {
    element.textContent = "motion";
    const cleanup = during();
    return {
      unmount() {
        cleanup?.();
        element.replaceChildren();
      },
    };
  };
  return checkProduct({ manifest, mount });
}

const view = document.defaultView ?? window;
const ignoreEvent = () => {};

it("reports direct storage writes even when restored and restores remaining state", async () => {
  view.localStorage.setItem("host", "original");
  try {
    const report = await run(() => {
      view.localStorage.clear();
      view.localStorage.setItem("host", "original");
      view.sessionStorage.setItem("draft", "1");
      return undefined;
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "globals.storage",
        status: "fail",
        details: expect.arrayContaining(["localStorage.clear()", "sessionStorage.setItem()"]),
      }),
    );
    expect(() => assertContract(report)).toThrow("globals.storage");
    expect(view.localStorage.getItem("host")).toBe("original");
    expect(view.sessionStorage.getItem("draft")).toBeNull();
  } finally {
    view.localStorage.removeItem("host");
    view.sessionStorage.removeItem("draft");
  }
});

it("reports leftover window and document listeners and removes them", async () => {
  let hits = 0;
  const listener = () => {
    hits += 1;
  };
  try {
    const report = await run(() => {
      view.addEventListener("motion-change", listener);
      view.document.addEventListener("motion-change", listener, true);
      return undefined;
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "unmount.releases-listeners",
        status: "fail",
        details: expect.arrayContaining([
          "window: motion-change",
          "document: motion-change (capture)",
        ]),
      }),
    );
    view.dispatchEvent(new Event("motion-change"));
    view.document.dispatchEvent(new Event("motion-change"));
    expect(hits).toBe(0);
  } finally {
    view.removeEventListener("motion-change", listener);
    view.document.removeEventListener("motion-change", listener, true);
  }
});

it("accepts removed, fired once and aborted global listeners", async () => {
  const report = await run(() => {
    const abort = new AbortController();
    view.addEventListener("motion-change", ignoreEvent, { once: true });
    view.document.addEventListener("motion-change", ignoreEvent, { signal: abort.signal });
    view.addEventListener("motion-remove", ignoreEvent, true);
    view.dispatchEvent(new Event("motion-change"));
    return () => {
      abort.abort();
      view.removeEventListener("motion-remove", ignoreEvent, { capture: true });
    };
  });
  expect(report.ok).toBe(true);
});

it("reports a product's own selectionchange listener", async () => {
  const listener = ignoreEvent.bind(null);
  try {
    const report = await run(() => {
      view.document.addEventListener("selectionchange", listener);
      return undefined;
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "unmount.releases-listeners",
        status: "fail",
        details: ["document: selectionchange"],
      }),
    );
  } finally {
    view.document.removeEventListener("selectionchange", listener);
  }
});

it("reports active timeouts and intervals, including when mount throws", async () => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let interval: number | undefined;
  const original = globalThis.setTimeout;
  try {
    const report = await checkProduct({
      manifest,
      mount() {
        timeout = setTimeout(() => {}, 60_000);
        interval = window.setInterval(() => {}, 60_000);
        throw new Error("mount failed");
      },
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "unmount.releases-timers",
        status: "fail",
        details: expect.arrayContaining(["setTimeout", "setInterval"]),
      }),
    );
    expect(globalThis.setTimeout).toBe(original);
  } finally {
    clearTimeout(timeout);
    window.clearInterval(interval);
  }
});

it("accepts a fired timeout and a cleared interval", async () => {
  const report = await run(() => {
    setTimeout(() => {}, 0);
    const interval = window.setInterval(() => {}, 60_000);
    return () => window.clearTimeout(interval);
  });
  expect(report.ok).toBe(true);
});

it("accepts a state-only pushState on the default test page", async () => {
  expect(location.pathname).toBe("/");
  const before = history.state;
  const report = await run(() => {
    history.pushState({ modal: true }, "");
    return undefined;
  });
  expect(report.ok).toBe(true);
  expect(history.state).toEqual(before);
});

it("accepts a query-only pushState on the default test page", async () => {
  expect(location.pathname).toBe("/");
  const before = location.href;
  const report = await run(() => {
    history.pushState(null, "", "?tab=1");
    return undefined;
  });
  expect(report.ok).toBe(true);
  expect(location.href).toBe(before);
});

it("reports replaceState outside the product even when back on a valid path at unmount", async () => {
  const before = location.href;
  const report = await run(() => {
    history.replaceState(null, "", "/motion");
    history.replaceState(null, "", "/other");
    history.replaceState(null, "", "/motion");
    return undefined;
  });
  expect(report.runtimeChecks).toContainEqual(
    expect.objectContaining({
      id: "globals.history",
      status: "fail",
      details: ["history.replaceState() outside /motion: /other"],
    }),
  );
  expect(location.href).toBe(before);
});

it("reports pushState outside the product even when back on a valid path at unmount", async () => {
  const before = window.location.href;
  try {
    const report = await run(() => {
      history.pushState(null, "", "/motion/explore");
      history.pushState(null, "", "/motion-other");
      history.pushState(null, "", "/motion?tab=recent");
      return undefined;
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({
        id: "globals.history",
        status: "fail",
        details: ["history.pushState() outside /motion: /motion-other"],
      }),
    );
    expect(window.location.href).toBe(before);
  } finally {
    history.replaceState(null, "", before);
  }
});

it("reports document-wide custom element registrations", async () => {
  const report = await run(() => {
    customElements.define("motion-example", class extends HTMLElement {});
    return undefined;
  });
  expect(report.runtimeChecks).toContainEqual(
    expect.objectContaining({
      id: "globals.custom-elements",
      status: "fail",
      details: ["customElements.define(motion-example)"],
    }),
  );
});

it("loads once and reports a product that cannot mount twice", async () => {
  let loads = 0;
  let mounts = 0;
  const report = await checkProduct({
    manifest,
    load() {
      loads += 1;
      return {
        mount(element) {
          mounts += 1;
          if (mounts > 1) throw new Error("mount used twice");
          element.textContent = "motion";
          return { unmount: () => element.replaceChildren() };
        },
      };
    },
  });
  expect(report.runtimeChecks).toContainEqual(
    expect.objectContaining({
      id: "mount.remount",
      status: "fail",
      details: [expect.stringContaining("mount used twice")],
    }),
  );
  expect(loads).toBe(1);
  expect(mounts).toBe(2);
});
