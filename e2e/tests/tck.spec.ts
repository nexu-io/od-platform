import type { checkProduct } from "@opendesignai/contracts/testing";
import { expect, test } from "@playwright/test";
import { tckOrigin } from "../env.ts";

declare global {
  interface Window {
    checkProduct: typeof checkProduct;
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
    const { localStorage: local, sessionStorage: session } = window;
    local.setItem("host", "original");
    session.setItem("host", "original");
    let nativeRead: string | null | undefined;
    const methods = await run(() => {
      const { localStorage, sessionStorage } = window;
      try {
        nativeRead = Storage.prototype.getItem.call(localStorage, "missing");
      } catch (error) {
        nativeRead = String(error);
      }
      localStorage.setItem("draft", "added");
      localStorage.removeItem("host");
      sessionStorage.clear();
    });
    const named = await run(() => {
      const { localStorage, sessionStorage } = window;
      localStorage["draft"] = "added";
      delete sessionStorage["host"];
    });

    return {
      nativeRead,
      methods: methods.runtimeChecks?.find(({ id }) => id === "globals.storage"),
      named: named.runtimeChecks?.find(({ id }) => id === "globals.storage"),
      localDraft: local.getItem("draft"),
      localHost: local.getItem("host"),
      sessionHost: session.getItem("host"),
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
