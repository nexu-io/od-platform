import type { RuntimeMode } from "@opendesignai/contracts";
import { readPreference, type ShellStorage } from "../storage/preference.ts";

const themeColors = { light: "#f4f4f4", dark: "#0c0d0e" };
type Theme = keyof typeof themeColors;
type ThemePreference = Theme | "system";

function readTheme(storage: Pick<ShellStorage, "get">, mode: RuntimeMode): ThemePreference {
  const fallback = mode === "embedded" ? "system" : "dark";
  const raw = readPreference(storage, "theme");
  if (raw !== null) {
    try {
      const preferences = JSON.parse(raw) as { theme?: unknown; embeddedTheme?: unknown } | null;
      const saved = mode === "embedded" ? preferences?.embeddedTheme : preferences?.theme;
      if (saved === "dark" || saved === "light" || saved === "system") return saved;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function bindTheme(
  doc: Document,
  storage: Pick<ShellStorage, "get">,
  system: MediaQueryList,
  mode: RuntimeMode,
): () => void {
  const preference = readTheme(storage, mode);
  const root = doc.documentElement;
  const themeColor = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const colorScheme = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const apply = () => {
    const theme = preference === "system" ? (system.matches ? "dark" : "light") : preference;
    root.dataset.theme = theme;
    if (themeColor) themeColor.content = themeColors[theme];
    if (colorScheme) colorScheme.content = theme;
  };
  root.setAttribute("data-od-ui", "");
  apply();
  if (preference !== "system") return () => {};
  system.addEventListener("change", apply);
  return () => system.removeEventListener("change", apply);
}
