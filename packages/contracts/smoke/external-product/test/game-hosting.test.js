import { productBasePath, productBinding } from "@opendesignai/contracts";
import { assertContract, checkProduct } from "@opendesignai/contracts/testing";
import { expect, it, vi } from "vitest";
import manifest from "../game.open-design.json" with { type: "json" };

it.each([productBasePath(manifest.name), "/fixture-host/nested"])(
  "uses the host basename %s and same-origin API from a deep link, with isolated lifecycle",
  async (basePath) => {
    const aborted = vi.fn();
    const send = vi.fn(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => {
              aborted();
              reject(new DOMException("Cancelled", "AbortError"));
            },
            { once: true },
          );
        }),
    );
    const release = document.createElement("meta");
    release.name = "od-release";
    release.content = `sha256:${"a".repeat(64)}`;
    document.head.append(release);
    vi.stubGlobal("fetch", send);
    const original = location.href;
    const sibling = document.createElement("a");
    sibling.className = "fixture-project";
    document.body.append(sibling);
    const padding = getComputedStyle(sibling).padding;
    try {
      history.replaceState(null, "", `${basePath}/editor/fixture?tab=play#preview`);
      const report = await checkProduct({
        manifest,
        load: () => import("../types/game-mount.ts"),
        host: { basePath },
        exercise: async ({ element, host }) => {
          expect(element.querySelector("a").pathname).toBe(`${basePath}/editor/fixture`);
          expect(getComputedStyle(element.querySelector("a")).padding).toBe("12px");
          expect(getComputedStyle(sibling).padding).toBe(padding);
          element.querySelector("button").click();
          expect(send).toHaveBeenCalledWith(
            `${productBinding(manifest).apiPrefix}/fixture-projects`,
            {
              credentials: "same-origin",
              mode: "same-origin",
              redirect: "error",
              signal: expect.any(AbortSignal),
              headers: expect.any(Headers),
            },
          );
          expect(send.mock.calls[0][1].headers.get("x-od-release")).toBe(release.content);
          await host.bridge.invoke("i18n@1", "setLocale", { locale: "zh-CN" });
          expect(element.querySelector("a").lang).toBe("zh-CN");
          expect(host.state.tracked.map(({ product }) => product)).toEqual(["opengame"]);
        },
      });
      assertContract(report);
      expect(report.runtimeChecks.find(({ id }) => id === "mount.remount").status).toBe("pass");
      expect(send.mock.calls[0][1].signal.aborted).toBe(true);
      expect(aborted).toHaveBeenCalledOnce();
      expect(productBinding(manifest).nav[0].href).toBe(productBasePath(manifest.name));
      expect(getComputedStyle(sibling).padding).toBe(padding);
    } finally {
      sibling.remove();
      release.remove();
      history.replaceState(null, "", original);
      vi.unstubAllGlobals();
    }
  },
);

it("refuses a host missing a required Game capability", async () => {
  const report = await checkProduct({
    manifest,
    load: () => import("../types/game-mount.ts"),
    host: { capabilities: manifest.od.capabilities.filter((id) => id !== "session@1") },
  });
  expect(report.ok).toBe(false);
  expect(report.negotiation).toMatchObject({ load: false, missingRequired: ["session@1"] });
});
