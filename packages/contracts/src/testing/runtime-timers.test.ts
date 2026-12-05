import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkProduct } from "./check-product.ts";

const manifest = {
  specVersion: "1",
  name: "motion",
  version: "1.0.0",
  od: { kind: "product", capabilities: [] },
};

it("accepts clearing timers across distinct window and global objects", async () => {
  const view = new Window({ url: "http://localhost/motion" });
  const doc = view.document as unknown as Document;
  vi.stubGlobal("document", doc);
  try {
    expect(doc.defaultView).not.toBe(globalThis);
    const report = await checkProduct({
      manifest,
      mount(element) {
        element.textContent = "motion";
        const windowTimeout = view.setTimeout(() => {}, 60_000);
        const globalTimeout = setTimeout(() => {}, 60_000);
        const windowInterval = view.setInterval(() => {}, 60_000);
        return {
          unmount() {
            globalThis.clearTimeout(windowTimeout);
            view.clearTimeout(globalTimeout);
            globalThis.clearInterval(windowInterval);
            element.replaceChildren();
          },
        };
      },
    });
    expect(report.runtimeChecks).toContainEqual(
      expect.objectContaining({ id: "unmount.releases-timers", status: "pass", details: [] }),
    );
    expect(report.ok).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    await view.happyDOM.close();
  }
});
