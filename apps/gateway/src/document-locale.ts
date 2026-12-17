import { isShellLocale } from "../../../registry/shell-locales.ts";
import type { PublishedRegistry } from "./registry.ts";

export function withDefaultLocale(html: string, registry: PublishedRegistry) {
  if (!html.includes('id="od-initial-theme"')) return html;
  const { defaultLocale: locale, mountBase, ogsdGame } = registry;
  const fallback = isShellLocale(locale) ? locale : "en";
  const shared = mountBase || ogsdGame ? " data-od-shared-locale" : "";
  return html.replace(/<html(?=[\s>])/i, `<html data-od-default-locale="${fallback}"${shared}`);
}
