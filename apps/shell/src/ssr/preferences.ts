import { negotiateLocale } from "@opendesignai/contracts";
import {
  isShellLocale,
  shellLocales,
  type ShellLocale,
} from "../../../../registry/shell-locales.ts";

export const localeCookie = "od_shell_locale";
export const themeCookie = "od_shell_theme";
export type DocumentTheme = "dark" | "light";

export function isDocumentTheme(value: unknown): value is DocumentTheme {
  return value === "dark" || value === "light";
}

export function requestPreferences(headers: Headers, defaultLocale: ShellLocale = "en") {
  const cookies = new Map(
    (headers.get("cookie") ?? "")
      .split(";")
      .map((pair) => pair.trim().split("=", 2) as [string, string]),
  );
  const savedLocale = cookies.get(localeCookie);
  const savedTheme = cookies.get(themeCookie);
  const languages = (headers.get("accept-language") ?? "")
    .split(",")
    .map((entry) => {
      const [tag = "", quality = "q=1"] = entry
        .trim()
        .split(";")
        .map((part) => part.trim());
      return { tag, quality: Number(quality.slice(2)) };
    })
    .filter(({ tag, quality }) => tag && quality > 0 && quality <= 1)
    .toSorted((a, b) => b.quality - a.quality);
  const supported = shellLocales.map(({ code }) => code);
  return {
    locale: isShellLocale(savedLocale)
      ? savedLocale
      : (languages.map(({ tag }) => negotiateLocale(tag, supported)).find(isShellLocale) ??
        defaultLocale),
    theme: isDocumentTheme(savedTheme) ? savedTheme : "dark",
  };
}
