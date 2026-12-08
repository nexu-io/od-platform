import type { Page } from "@playwright/test";

type Invocation = { capability: string; method: string; params?: Record<string, unknown> };
type NativeFixture = {
  calls: Invocation[];
  emit(capability: string, event: string, payload: unknown): void;
};

declare global {
  interface Window {
    odNativeFixture?: NativeFixture;
  }
}

export async function installNativeFixture(
  page: Page,
  options: { version?: string; locale?: string | null; refuseExternal?: boolean } = {},
) {
  await page.addInitScript(
    ({ version, locale, refuseExternal }) => {
      const listeners = new Map<string, Set<(data: unknown) => void>>();
      const calls: Invocation[] = [];
      const emit = (capability: string, event: string, payload: unknown) => {
        for (const cb of listeners.get(`${capability}.${event}`) ?? []) cb(payload);
      };
      let nativeLocale = locale;
      let loginState: unknown = { status: "idle" };
      window.odNativeFixture = {
        calls,
        emit(capability, event, payload) {
          if (capability === "account" && event === "state") loginState = payload;
          emit(capability, event, payload);
        },
      };
      const snapshot = () => ({ values: { locale: nativeLocale } });
      const descriptor = (name: string, methods: string[], events: string[]) => ({
        name,
        methods,
        events,
        version,
        status: "available",
      });
      Object.assign(window, {
        __OPENMOTION_HOST__: {
          async info() {
            return {
              hostKind: "desktop",
              contractVersion: version,
              platform: "darwin",
              activeStudioUrl: location.origin,
            };
          },
          async capabilities() {
            return [
              descriptor("window", ["rendererReady", "openExternal"], ["focus", "menuAction"]),
              descriptor("account", ["getLoginState", "startBrowserLogin"], ["state"]),
              descriptor("preferences", ["getAll", "set"], ["changed"]),
              descriptor("telemetry", ["setEnabled", "recordEvent"], []),
            ];
          },
          async invoke(capability: string, method: string, params?: Record<string, unknown>) {
            calls.push({ capability, method, ...(params && { params }) });
            let data: unknown;
            switch (`${capability}.${method}`) {
              case "window.rendererReady":
                data = { ok: true };
                break;
              case "window.openExternal":
                data = { ok: !refuseExternal };
                break;
              case "account.getLoginState":
                data = loginState;
                break;
              case "account.startBrowserLogin":
                loginState = { status: "pending" };
                emit("account", "state", loginState);
                data = { mode: "browser-handoff" };
                break;
              case "preferences.getAll":
                data = snapshot();
                break;
              case "preferences.set":
                nativeLocale = String(params?.value);
                emit("preferences", "changed", snapshot());
                data = { snapshot: snapshot() };
                break;
              default:
                data = { ok: true };
            }
            return { ok: true, data };
          },
          subscribe(capability: string, event: string, callback: (payload: unknown) => void) {
            const key = `${capability}.${event}`;
            const slots = listeners.get(key) ?? new Set();
            slots.add(callback);
            listeners.set(key, slots);
            return () => slots.delete(callback);
          },
        },
      });
    },
    {
      version: options.version ?? "1.0.0",
      locale: options.locale ?? null,
      refuseExternal: options.refuseExternal ?? false,
    },
  );
}

export function nativeCalls(page: Page, method: string) {
  return page.evaluate(
    (name) => window.odNativeFixture?.calls.filter((call) => call.method === name) ?? [],
    method,
  );
}

export function nativeEvent(page: Page, capability: string, event: string, payload: unknown) {
  return page.evaluate(
    (message) => window.odNativeFixture?.emit(message.capability, message.event, message.payload),
    { capability, event, payload },
  );
}
