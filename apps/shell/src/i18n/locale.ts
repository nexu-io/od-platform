import { negotiateLocale } from "@opendesignai/contracts";
import {
  isShellLocale,
  shellLocales,
  type ShellLocale,
} from "../../../../registry/shell-locales.ts";
import { readPreference, type ShellStorage } from "../storage/preference.ts";

const codes = shellLocales.map(({ code }) => code);

export function resolveShellLocale(
  storage: Pick<ShellStorage, "get"> | undefined,
  languages: readonly string[],
  fallback: ShellLocale = "en",
): ShellLocale {
  const saved = readPreference(storage, "locale");
  if (isShellLocale(saved)) return saved;
  return (
    languages.map((tag) => negotiateLocale(tag.replaceAll("_", "-"), codes)).find(isShellLocale) ??
    fallback
  );
}
