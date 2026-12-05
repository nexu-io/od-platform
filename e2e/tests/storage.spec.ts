import { setTimeout } from "node:timers/promises";
import { expect, test } from "@playwright/test";

const legacyKey = "hf-studio-ui-preferences";
const rounds = 60;
const probePath = "/storage-regression";

declare global {
  interface Window {
    writePreference: (value: string) => Promise<void>;
  }
}

for (const settle of [false, true]) {
  test(`legacy preferences retain both tabs' writes ${settle ? "after propagation" : "immediately"}`, async ({
    context,
    page: observer,
  }) => {
    await context.route(`**${probePath}`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Storage regression</title>" }),
    );
    const [themeTab, productTab] = await Promise.all([context.newPage(), context.newPage()]);
    const writers = [themeTab, productTab];
    await Promise.all([...writers, observer].map((page) => page.goto(probePath)));
    await Promise.all(
      writers.map((page, index) =>
        page.evaluate(
          async ({ legacyKey: oldKey, themeWriter }) => {
            const persistencePath = "/src/storage/persistence.ts";
            const { createPersistence } = (await import(
              persistencePath
            )) as typeof import("../../apps/shell/src/storage/persistence.ts");
            const { shell, forProduct } = createPersistence({
              legacyKeys: new Map([["alpha", [{ key: "ui", legacy: oldKey }]]]),
            });
            if (themeWriter) {
              window.writePreference = async (value) => {
                await shell.set("theme", value);
              };
              return;
            }
            const providerPath = "/src/bridge/storage.ts";
            const bridgePath = "/src/bridge/product-bridge.ts";
            const { storageProvider } = (await import(
              providerPath
            )) as typeof import("../../apps/shell/src/bridge/storage.ts");
            const { createProductBridge } = (await import(
              bridgePath
            )) as typeof import("../../apps/shell/src/bridge/product-bridge.ts");
            const { bridge } = createProductBridge("alpha", [storageProvider(forProduct("alpha"))]);
            window.writePreference = async (value) => {
              const result = await bridge.invoke("storage@1", "set", { key: "ui", value });
              if (!result.ok) throw new Error(result.error.code);
            };
          },
          { legacyKey, themeWriter: index === 0 },
        ),
      ),
    );
    await themeTab.evaluate(() => window.writePreference('{"theme":"t0"}'));
    await productTab.evaluate(() => window.writePreference('{"panel":0}'));

    const lostFields = [];
    for (let panel = 1; panel <= rounds; panel++) {
      const theme = `t${panel}`;
      const values = [JSON.stringify({ theme }), JSON.stringify({ panel })] as const;
      const startAt = Date.now() + 20;
      await Promise.all(
        writers.map((page, index) =>
          page.evaluate(
            ({ start, value }) => {
              while (Date.now() < start) {}
              return window.writePreference(value);
            },
            { start: startAt, value: index === 0 ? values[0] : values[1] },
          ),
        ),
      );
      if (settle) await setTimeout(100);

      const state = await observer.evaluate((key) => {
        const { localStorage: local } = window;
        return {
          current: [local.getItem("od.shell.v1.theme"), local.getItem("od.alpha.v1.ui")],
          legacy: local.getItem(key),
        };
      }, legacyKey);
      if (settle) {
        const copies = await Promise.all(
          writers.map((page) =>
            page.evaluate((key) => {
              const { localStorage: local } = window;
              return local.getItem(key);
            }, legacyKey),
          ),
        );
        expect(copies).toEqual([state.legacy, state.legacy]);
      }
      expect(state.current).toEqual(values);
      const legacy = state.legacy === null ? null : JSON.parse(state.legacy);
      if (legacy?.theme !== theme || legacy?.panel !== panel) {
        lostFields.push({ round: panel, expected: { theme, panel }, legacy });
      }
    }
    const summary = `${lostFields.length}/${rounds} rounds lost legacy fields ${settle ? "after propagation" : "immediately"}`;
    console.log(summary);
    expect(lostFields.slice(0, 2), summary).toEqual([]);
  });
}
