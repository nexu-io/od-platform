import type { checkProduct } from "@opendesignai/contracts/testing";
import { expect, test } from "@playwright/test";
import type { browserStorage } from "../../apps/shell/src/storage/persistence.ts";
import { tckOrigin } from "../env.ts";

declare global {
  interface Window {
    checkProduct: typeof checkProduct;
    browserStorage: typeof browserStorage;
  }
}

test("TCK preserves native storage receivers and reports and restores writes", async ({ page }) => {
  await page.goto(tckOrigin);
  await page.waitForFunction(() => typeof window.checkProduct === "function");
  const result = await page.evaluate(async () => {
    const manifest = {
      specVersion: "1",
      name: "alpha",
      version: "1.0.0",
      od: { kind: "product", capabilities: [] },
    };
    const run = (probe: () => void) =>
      window.checkProduct({
        manifest,
        mount(element) {
          element.textContent = "alpha";
          probe();
          return { unmount: () => element.replaceChildren() };
        },
      });
    const hostLocal = window.browserStorage("local");
    const hostSession = window.browserStorage("session");
    hostLocal.setItem("host", "original");
    hostSession.setItem("host", "original");
    let nativeRead: string | null | undefined;
    const methods = await run(() => {
      const local = window.browserStorage("local");
      const session = window.browserStorage("session");
      try {
        nativeRead = Storage.prototype.getItem.call(local, "missing");
      } catch (error) {
        nativeRead = String(error);
      }
      local.setItem("draft", "added");
      local.removeItem("host");
      session.clear();
    });
    const named = await run(() => {
      window.browserStorage("local")["draft"] = "added";
      delete window.browserStorage("session")["host"];
    });

    return {
      nativeRead,
      methods: methods.runtimeChecks?.find(({ id }) => id === "globals.storage"),
      named: named.runtimeChecks?.find(({ id }) => id === "globals.storage"),
      localDraft: hostLocal.getItem("draft"),
      localHost: hostLocal.getItem("host"),
      sessionHost: hostSession.getItem("host"),
    };
  });
  expect(result).toMatchObject({
    nativeRead: null,
    methods: {
      status: "fail",
      details: ["localStorage.setItem()", "localStorage.removeItem()", "sessionStorage.clear()"],
    },
    named: {
      status: "fail",
      details: ["localStorage.contents changed", "sessionStorage.contents changed"],
    },
    localDraft: null,
    localHost: "original",
    sessionHost: "original",
  });
});
