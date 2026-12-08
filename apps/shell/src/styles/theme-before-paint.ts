import { isShellLocale } from "../../../../registry/shell-locales.ts";
import { resolveShellLocale } from "../i18n/locale.ts";
import { createPersistence } from "../storage/persistence.ts";
import { applyInitialTheme } from "./theme.ts";

const { shell } = createPersistence();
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
