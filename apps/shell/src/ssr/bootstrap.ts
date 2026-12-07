import { isPlainObject } from "@opendesignai/contracts";
import { isShellLocale, type ShellLocale } from "../../../../registry/shell-locales.ts";
import { parsePublicRegistry, type ShellRegistry } from "../registry.ts";
import { isDocumentTheme, type DocumentTheme } from "./preferences.ts";

import { readStreamPlan, type StreamPlan } from "./slots.ts";

export const bootstrapId = "od-shell-bootstrap";

type InitialDocument = {
  href: string;
  locale: ShellLocale;
  theme: DocumentTheme;
  hydrate: boolean;
  stream?: StreamPlan;
};

export type ShellBootstrap = {
  registry: ShellRegistry;
  document: InitialDocument;
};

export function readBootstrap(
  value: string | null | undefined,
  href: string,
): ShellBootstrap | undefined {
  if (!value) return;
  try {
    const raw: unknown = JSON.parse(value);
    if (!isPlainObject(raw) || !isPlainObject(raw.document)) return;
    const { locale, theme, hydrate } = raw.document;
    if (
      raw.document.href !== href ||
      !isShellLocale(locale) ||
      !isDocumentTheme(theme) ||
      typeof hydrate !== "boolean"
    )
      return;
    const registry = parsePublicRegistry(raw.registry);
    const stream = readStreamPlan(raw.document.stream);
    if (registry)
      return { registry, document: { href, locale, theme, hydrate, ...(stream && { stream }) } };
  } catch {
    // fail-open: an unreadable payload uses the regular registry request.
    return;
  }
}
