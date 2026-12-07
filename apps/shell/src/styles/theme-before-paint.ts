import { resolveShellLocale } from "../i18n/locale.ts";
import { createPersistence } from "../storage/persistence.ts";
import { applyInitialTheme } from "./theme.ts";

const { shell } = createPersistence();
const preferences: Pick<typeof shell, "get"> = { get: (key) => shell.get(key, "local", false) };
applyInitialTheme(document, preferences, matchMedia("(prefers-color-scheme: dark)"));
const locale = resolveShellLocale(preferences, navigator.languages);
if (locale === "zh-CN") document.documentElement.dataset.odBootLocale = "zh";
