import { createPersistence } from "../storage/persistence.ts";
import { applyInitialTheme } from "./theme.ts";

if (!document.documentElement.hasAttribute("data-od-ssr")) {
  const { shell } = createPersistence();
  applyInitialTheme(
    document,
    { get: (key) => shell.get(key, "local", false) },
    matchMedia("(prefers-color-scheme: dark)"),
  );
}
