import { productBasePath, productBinding } from "@opendesignai/contracts";
import { assertContract, checkProduct } from "@opendesignai/contracts/testing";
import { expect, it, vi } from "vitest";
import manifest from "../game.open-design.json" with { type: "json" };
import { mount } from "../types/game-mount.ts";

it.each([...new Set([productBasePath(manifest.name), "/game/app"])])(
  "uses the host basename %s and same-origin API from a deep link, with isolated lifecycle",
  async (basePath) => {
    const send = vi.fn(async () => new Response("{}"));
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
        mount,
        host: { basePath },
        exercise: ({ element, host }) => {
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
            },
          );
          expect(host.state.tracked.map(({ product }) => product)).toEqual(["opengame"]);
        },
      });
      assertContract(report);
      expect(report.runtimeChecks.find(({ id }) => id === "mount.remount").status).toBe("pass");
      expect(send.mock.calls[0][1].signal.aborted).toBe(true);
      expect(getComputedStyle(sibling).padding).toBe(padding);
    } finally {
      sibling.remove();
      history.replaceState(null, "", original);
      vi.unstubAllGlobals();
    }
  },
);

it("refuses a host missing a required Game capability", async () => {
  const report = await checkProduct({
    manifest,
    mount,
    host: { capabilities: manifest.od.capabilities.filter((id) => id !== "session@1") },
  });
  expect(report.ok).toBe(false);
  expect(report.negotiation).toMatchObject({ load: false, missingRequired: ["session@1"] });
});
