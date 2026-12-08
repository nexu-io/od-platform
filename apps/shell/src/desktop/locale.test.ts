import { expect, it, vi } from "vitest";
import { createI18n } from "../i18n/i18n.ts";
import { persistence } from "../session/session.fixture.ts";
import { syncDesktopLocale } from "./locale.ts";
import type { DesktopHost } from "./host.ts";

const snapshot = (value: unknown) => ({ values: { locale: value } });

function fixture(locale: string | null, writable = true) {
  let changed: ((payload: unknown) => void) | undefined;
  const invoke = vi.fn<DesktopHost["invoke"]>(async (_capability, method, params) => {
    if (method === "getAll") return snapshot(locale);
    if (method === "set") {
      changed?.(snapshot(params?.value));
      return { snapshot: snapshot(params?.value) };
    }
  });
  const stop = vi.fn<() => void>();
  const host: DesktopHost = {
    hasMethod: () => writable,
    invoke,
    subscribe(_capability, _event, listener) {
      changed = listener;
      return stop;
    },
  };
  const storage = persistence();
  storage.set("locale", "fr");
  const i18n = createI18n({ storage });
  return {
    host,
    invoke,
    i18n,
    storage,
    stop,
    change: (value: unknown) => changed?.(snapshot(value)),
  };
}

it("prefers native locale at startup and synchronizes both directions without echoes", async () => {
  const f = fixture("zh-CN");
  const dispose = await syncDesktopLocale(f.host, f.i18n);
  expect(f.i18n.getSnapshot().locale).toBe("zh-CN");
  expect(f.storage.get("locale")).toBe("zh-CN");
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith("preferences", "getAll");

  await f.i18n.setLocale({ locale: "en" });
  expect(f.invoke).toHaveBeenLastCalledWith("preferences", "set", { key: "locale", value: "en" });
  f.change("ja");
  await vi.waitFor(() => expect(f.i18n.getSnapshot().locale).toBe("ja"));
  f.change(null);
  f.change("unsupported");
  expect(f.invoke).toHaveBeenCalledTimes(2);
  expect(f.i18n.getSnapshot().locale).toBe("ja");
  dispose();
  expect(f.stop).toHaveBeenCalledTimes(1);
});

it.each([null, "unsupported"])(
  "initializes unset or unsupported native locale %s from shell",
  async (locale) => {
    const f = fixture(locale);
    const dispose = await syncDesktopLocale(f.host, f.i18n);
    expect(f.i18n.getSnapshot().locale).toBe("fr");
    expect(f.invoke).toHaveBeenLastCalledWith("preferences", "set", { key: "locale", value: "fr" });
    dispose();
  },
);

it("retains shell locale when the native write is not supported", async () => {
  const f = fixture(null, false);
  const dispose = await syncDesktopLocale(f.host, f.i18n);
  await f.i18n.setLocale({ locale: "en" });
  expect(f.i18n.getSnapshot().locale).toBe("en");
  expect(f.invoke).toHaveBeenCalledTimes(1);
  dispose();
});
