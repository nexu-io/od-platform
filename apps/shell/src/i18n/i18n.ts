import { hostErr, hostOk, provideCapability } from "@opendesignai/contracts";
import {
  isShellLocale,
  shellLocales,
  type ShellLocale,
} from "../../../../registry/shell-locales.ts";
import type { ShellStorage } from "../storage/preference.ts";
import { resolveShellLocale } from "./locale.ts";
import { loadShellMessages, type ShellMessages } from "./messages.ts";

export interface I18nOptions {
  storage?: Pick<ShellStorage, "get"> & {
    set(key: "locale", value: ShellLocale): void | Promise<void>;
  };
  languages?: readonly string[] | undefined;
  defaultLocale?: ShellLocale | undefined;
  onChange?(locale: ShellLocale): void;
}

export function createI18n({
  storage,
  languages = [],
  defaultLocale = "en",
  onChange,
}: I18nOptions = {}) {
  const initialLocale = resolveShellLocale(storage, languages, defaultLocale);
  let snapshot: { locale: ShellLocale; messages?: ShellMessages } = { locale: initialLocale };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const loadMessages = async () => {
    const current = snapshot;
    const messages = await loadShellMessages(current.locale);
    if (snapshot !== current || !messages) return;
    snapshot = { locale: current.locale, messages };
    notify();
  };

  const applyLocale = (locale: ShellLocale) => {
    if (snapshot.locale === locale) return;
    snapshot = { locale };
    notify();
    onChange?.(locale);
    void loadMessages();
  };

  const setLocale = async ({ locale }: { locale: string }) => {
    if (!isShellLocale(locale)) return hostErr("INVALID_PARAMS", "unsupported shell locale");
    try {
      const pending = storage?.set("locale", locale);
      if (pending) await pending;
    } catch (error) {
      if (error instanceof DOMException && error.name === "QuotaExceededError") {
        return hostErr("QUOTA_EXCEEDED", "browser storage quota exceeded");
      }
      return hostErr("INTERNAL_ERROR", "could not save the shell locale");
    }
    applyLocale(locale);
    return hostOk({ locale });
  };

  const provider = provideCapability("i18n@1", {
    getLocale: () => hostOk({ locale: snapshot.locale }),
    setLocale,
    listLocales: () =>
      hostOk({ locales: shellLocales.map(({ code, label }) => ({ code, label })) }),
  });

  return {
    provider,
    setLocale,
    loadMessages,
    refreshLocale: () => applyLocale(resolveShellLocale(storage, languages, defaultLocale)),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
