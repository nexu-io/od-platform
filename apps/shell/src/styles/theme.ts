import { isPlainObject, type RuntimeMode } from "@opendesignai/contracts";
import { readPreference, type ShellStorage } from "../storage/preference.ts";

const themeColors = { light: "#f4f4f4", dark: "#0c0d0e" };
type Theme = keyof typeof themeColors;
export type ThemePreference = Theme | "system";

function readPreferences(storage: Pick<ShellStorage, "get">): Record<string, unknown> {
  const raw = readPreference(storage, "theme");
  if (raw === null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return isPlainObject(value) ? value : {};
  } catch {
    // fail-open: unreadable theme preferences fall back to the defaults.
    return {};
  }
}

const preferenceKey = (mode: RuntimeMode) => (mode === "embedded" ? "embeddedTheme" : "theme");

function readTheme(
  storage: Pick<ShellStorage, "get">,
  mode: RuntimeMode,
  fallback?: Theme,
): ThemePreference {
  const saved = readPreferences(storage)[preferenceKey(mode)];
  if (saved === "dark" || saved === "light" || saved === "system") return saved;
  return mode === "embedded" ? "system" : (fallback ?? "dark");
}

export function createTheme(storage: ShellStorage, bind: () => () => void, fallback?: Theme) {
  let unbind = bind();
  return {
    preference: () => readTheme(storage, "web", fallback),
    async setPreference(value: ThemePreference) {
      await storage.set("theme", JSON.stringify({ ...readPreferences(storage), theme: value }));
      unbind();
      unbind = bind();
    },
  };
}

export function bindTheme(
  doc: Document,
  storage: Pick<ShellStorage, "get">,
  system: MediaQueryList,
  mode: RuntimeMode,
  documentTheme?: { fallback: Theme; onApplied(theme: Theme): void },
): () => void {
  const preference = readTheme(storage, mode, documentTheme?.fallback);
  const apply = () => {
    const theme = applyTheme(doc, system, preference);
    documentTheme?.onApplied(theme);
  };
  apply();
  if (preference !== "system") return () => {};
  system.addEventListener("change", apply);
  return () => system.removeEventListener("change", apply);
}

export function applyInitialTheme(
  doc: Document,
  storage: Pick<ShellStorage, "get">,
  system: MediaQueryList,
) {
  applyTheme(doc, system, readTheme(storage, "web"));
}

function applyTheme(doc: Document, system: MediaQueryList, preference: ThemePreference) {
  const theme = preference === "system" ? (system.matches ? "dark" : "light") : preference;
  const root = doc.documentElement;
  root.setAttribute("data-od-ui", "");
  root.dataset.theme = theme;
  const themeColor = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColor) themeColor.content = themeColor.dataset[theme] ?? themeColors[theme];
  const colorScheme = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (colorScheme) colorScheme.content = theme;
  return theme;
}
