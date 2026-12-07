import { resolveShellLocale } from "../i18n/locale.ts";
import { createPersistence } from "../storage/persistence.ts";
import { applyInitialTheme } from "./theme.ts";

if (!document.documentElement.hasAttribute("data-od-ssr")) {
  const { shell } = createPersistence();
  const preferences: Pick<typeof shell, "get"> = { get: (key) => shell.get(key, "local", false) };
  applyInitialTheme(document, preferences, matchMedia("(prefers-color-scheme: dark)"));
  document.documentElement.dataset.odBootLocale = resolveShellLocale(
    preferences,
    navigator.languages.length > 0 ? navigator.languages : [navigator.language],
  );
}
