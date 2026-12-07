import { createPersistence } from "../storage/persistence.ts";
import { readPreference } from "../storage/preference.ts";
import { applyInitialTheme } from "./theme.ts";

const { shell } = createPersistence();
const preferences: Pick<typeof shell, "get"> = { get: (key) => shell.get(key, "local", false) };
applyInitialTheme(document, preferences, matchMedia("(prefers-color-scheme: dark)"));
const locale = readPreference(preferences, "locale") ?? navigator.language;
if (/^zh(?:[-_]|$)/i.test(locale)) document.documentElement.dataset.odBootLocale = "zh";
