import { isPlainObject } from "@opendesignai/contracts";
import { isShellLocale, type ShellLocale } from "../../../../registry/shell-locales.ts";
import type { createI18n } from "../i18n/i18n.ts";
import type { DesktopHost } from "./host.ts";

function readLocale(snapshot: unknown) {
  if (!isPlainObject(snapshot) || !isPlainObject(snapshot.values)) return;
  const value = snapshot.values.locale;
  return value === null || typeof value === "string" ? value : undefined;
}

export async function syncDesktopLocale(host: DesktopHost, i18n: ReturnType<typeof createI18n>) {
  let revision = 0;
  let native: string | null | undefined;
  let initialEvent: string | null | undefined;
  let initializing = true;
  let inFlight: ShellLocale | undefined;
  let desired: ShellLocale | undefined;
  let writing = false;
  let previous = i18n.getSnapshot().locale;

  const apply = async (value: string | null | undefined) => {
    if (value === undefined || value === native) return;
    native = value;
    if (
      !isShellLocale(value) ||
      (value === inFlight && desired !== undefined) ||
      value === i18n.getSnapshot().locale
    )
      return;
    desired = undefined;
    previous = value;
    await i18n.setLocale({ locale: value });
    previous = i18n.getSnapshot().locale;
  };

  const write = async () => {
    if (writing || !host.hasMethod("preferences", "set")) return;
    writing = true;
    try {
      while (desired !== undefined) {
        const locale = desired;
        desired = undefined;
        if (locale === native) continue;
        inFlight = locale;
        const current = revision;
        const result = await host.invoke("preferences", "set", { key: "locale", value: locale });
        if (current === revision && isPlainObject(result) && readLocale(result.snapshot) === locale)
          await apply(locale);
        inFlight = undefined;
      }
    } finally {
      writing = false;
    }
  };

  const stopNative = host.subscribe("preferences", "changed", (snapshot) => {
    const value = readLocale(snapshot);
    if (value === undefined) return;
    if (initializing) {
      if (value === initialEvent) return;
      initialEvent = value;
      revision++;
    } else if (value !== native) {
      revision++;
      void apply(value);
    }
  });
  const initial = await host.invoke("preferences", "getAll");
  let current: number;
  do {
    current = revision;
    await apply(initialEvent === undefined ? readLocale(initial) : initialEvent);
  } while (current !== revision);
  initializing = false;
  if (native !== undefined && !isShellLocale(native)) {
    desired = i18n.getSnapshot().locale;
    void write();
  }
  const stopShell = i18n.subscribe(() => {
    const locale = i18n.getSnapshot().locale;
    if (locale === previous) return;
    previous = locale;
    desired = locale === native && inFlight === undefined ? undefined : locale;
    void write();
  });
  return () => {
    stopNative?.();
    stopShell();
    desired = undefined;
  };
}
