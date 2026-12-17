import { isShellLocale } from "../../../../registry/shell-locales.ts";
import { resolveShellLocale } from "../i18n/locale.ts";
import { startSessionRequest } from "../session/startup-session.ts";
import { createPersistence } from "../storage/persistence.ts";
import { applyInitialTheme } from "./theme.ts";

const { shell } = createPersistence({
  dualWrite: import.meta.env.VITE_OD_STORAGE_DUAL_WRITE !== "0",
  sharedLocale: document.documentElement.hasAttribute("data-od-shared-locale"),
});
if (!Reflect.has(window, "__OPENMOTION_HOST__"))
  document.addEventListener("readystatechange", () => startSessionRequest(document, shell), {
    once: true,
  });
const preferences: Pick<typeof shell, "get"> = { get: (key) => shell.get(key, "local", false) };
applyInitialTheme(document, preferences, matchMedia("(prefers-color-scheme: dark)"));
const fallback = document.documentElement.dataset.odDefaultLocale;
const locale = resolveShellLocale(
  preferences,
  navigator.languages.length > 0 ? navigator.languages : [navigator.language],
  isShellLocale(fallback) ? fallback : undefined,
);
document.documentElement.dataset.odBootLocale = locale;

const assets = document.currentScript?.getAttribute("data-od-locales");
if (assets && isShellLocale(fallback) && !Reflect.has(window, "__OPENMOTION_HOST__")) {
  const href = (JSON.parse(assets) as Record<string, string>)[locale];
  if (href) {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.crossOrigin = "";
    link.href = href;
    document.head.append(link);
  }
}

// HTTP omits fragments, so a legacy root bookmark can look like Explore to the gateway.
if (/^\/+$/u.test(location.pathname) && location.hash) {
  const observer = new MutationObserver(() => {
    const startup = document.querySelector<HTMLElement>("[data-od-startup]");
    if (startup) {
      delete startup.dataset.odStartupRoute;
      observer.disconnect();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => observer.disconnect(), { once: true });
}
