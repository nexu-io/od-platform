import { isShellLocale } from "../../../registry/shell-locales.ts";

export function withDefaultLocale(html: string, locale: unknown) {
  if (!html.includes('id="od-initial-theme"')) return html;
  const fallback = isShellLocale(locale) ? locale : "en";
  return html.replace(/<html(?=[\s>])/i, `<html data-od-default-locale="${fallback}"`);
}
