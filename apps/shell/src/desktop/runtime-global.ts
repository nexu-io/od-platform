import legacyClient from "../../../../registry/legacy-client.json" with { type: "json" };

// @temporary legacy-desktop-runtime-global
const desktopGlobals = ["__OD_HOST__", legacyClient.desktopBridge];

export function hasDesktopRuntime(browser: Window) {
  return desktopGlobals.some((name) => Reflect.has(browser, name));
}

export function readDesktopRuntime(browser: Window): unknown {
  for (const name of desktopGlobals) {
    const runtime: unknown = Reflect.get(browser, name);
    if (runtime != null) return runtime;
  }
}
