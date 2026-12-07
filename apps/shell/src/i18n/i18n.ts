import { hostErr, hostOk, negotiateLocale, provideCapability } from "@opendesignai/contracts";
import {
  isShellLocale,
  shellLocales,
  type ShellLocale,
} from "../../../../registry/shell-locales.ts";
import { readPreference, type ShellStorage } from "../storage/preference.ts";
import { loadShellMessages, type ShellMessages } from "./messages.ts";

const codes = shellLocales.map(({ code }) => code);

export interface I18nOptions {
  storage?: Pick<ShellStorage, "get"> & {
    set(key: "locale", value: ShellLocale): void | Promise<void>;
  };
  languages?: readonly string[] | undefined;
  defaultLocale?: ShellLocale | undefined;
  initialLocale?: ShellLocale | undefined;
  onChange?(locale: ShellLocale): void;
}

export function createI18n({
  storage,
  languages = [],
  defaultLocale = "en",
  initialLocale,
  onChange,
}: I18nOptions = {}) {
  const saved = readPreference(storage, "locale");
  const preferredLocale = isShellLocale(saved)
    ? saved
    : (languages
        .map((tag) => negotiateLocale(tag.replaceAll("_", "-"), codes))
        .find(isShellLocale) ?? defaultLocale);
  let snapshot: { locale: ShellLocale; messages?: ShellMessages } = {
    locale: initialLocale ?? preferredLocale,
  };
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
    if (snapshot.locale !== locale) {
      snapshot = { locale };
      notify();
      onChange?.(locale);
      void loadMessages();
    }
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
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
