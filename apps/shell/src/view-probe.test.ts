import { expect, it } from "vitest";
import { connectShell } from "@opendesignai/shell-sdk";
import { createProductBridge } from "./bridge/product-bridge.ts";
import { createViewProbe } from "./view-probe.ts";

it("reports the mounted product, clears before routing and ignores old reports", async () => {
  let href = "/motion/editor/p_42";
  const listeners = new Set<() => void>();
  const dataset: DOMStringMap = {};
  const probe = createViewProbe(
    {
      href: () => href,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    dataset,
  );
  let active = true;
  const mount = probe.product("motion", () => active);
  const sdk = await connectShell(createProductBridge("motion", [mount.provider]).bridge);
  const report = { href, view: { route: "editor", params: { projectId: "p_42" } } };
  await expect(sdk.reportView?.(report)).resolves.toEqual({ ok: true, data: null });
  expect(dataset).toEqual({});
  mount.present();
  expect(dataset).toEqual({
    odViewProduct: "motion",
    odViewRoute: "editor",
    odViewParams: '{"projectId":"p_42"}',
    odViewStable: "true",
  });
  href = "/beta";
  for (const listener of listeners) listener();
  expect(dataset).toEqual({});
  await sdk.reportView?.(report);
  await sdk.reportView?.({ ...report, href });
  expect(dataset).toEqual({});
  probe.report("shell", href, { route: "settings", params: { section: "account" } });
  await sdk.reportView?.({ href, view: null });
  expect(dataset.odViewProduct).toBe("shell");
  href = report.href;
  for (const listener of listeners) listener();
  active = false;
  await sdk.reportView?.(report);
  expect(dataset).toEqual({});
});

it("allows explicit invalidation and does not expose the SDK method on ordinary hosts", async () => {
  const href = "/motion";
  const dataset: DOMStringMap = {};
  const probe = createViewProbe({ href: () => href, subscribe: () => () => {} }, dataset);
  const mount = probe.product("motion", () => true);
  const sdk = await connectShell(createProductBridge("motion", [mount.provider]).bridge);
  await sdk.reportView?.({ href, view: { route: "home", params: {} } });
  await sdk.reportView?.({ href, view: null });
  mount.present();
  expect(dataset).toEqual({});
  const ordinary = await connectShell(createProductBridge("motion", []).bridge);
  expect(ordinary.reportView).toBeUndefined();
  expect(ordinary.available("viewProbe@1")).toBe(false);
  await expect(
    ordinary.bridge.invoke("viewProbe@1", "reportView", { href, view: null }),
  ).resolves.toMatchObject({
    ok: false,
    error: { code: "UNSUPPORTED" },
  });
});

it("does not publish a pending report after navigation away and back before presentation", async () => {
  let href = "/motion";
  const listeners: (() => void)[] = [];
  const dataset: DOMStringMap = {};
  const probe = createViewProbe(
    {
      href: () => href,
      subscribe: (listener) => {
        listeners.push(listener);
        return () => {};
      },
    },
    dataset,
  );
  const mount = probe.product("motion", () => true);
  const sdk = await connectShell(createProductBridge("motion", [mount.provider]).bridge);
  await sdk.reportView?.({ href, view: { route: "home", params: {} } });
  href = "/motion/editor";
  for (const listener of listeners) listener();
  href = "/motion";
  for (const listener of listeners) listener();
  mount.present();
  expect(dataset).toEqual({});
});

it.each([
  ["/studios/game/editor/p_42", true],
  ["/game/studios/p_42", false],
])("only publishes a Game view within its mount at %s", async (href, allowed) => {
  const dataset: DOMStringMap = {};
  const probe = createViewProbe({ href: () => href, subscribe: () => () => {} }, dataset);
  const mount = probe.product("game", () => true);
  const sdk = await connectShell(createProductBridge("game", [mount.provider]).bridge);
  mount.present();
  await sdk.reportView?.({ href, view: { route: "editor", params: {} } });
  expect(dataset.odViewProduct).toBe(allowed ? "game" : undefined);
});
