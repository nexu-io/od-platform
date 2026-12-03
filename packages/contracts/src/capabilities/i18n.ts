/**
 * `i18n@1`: the shell owns the language. The initial locale arrives as `MountContext.locale`;
 * changes arrive as `localeChanged`. Products translate their own namespace with whatever
 * runtime they like, but never write `<html lang>`, `document.title` or `<meta>` tags.
 */
import type { CapabilityDefinition } from "./types.ts";

export type LocaleOption = {
  /** BCP 47 tag, e.g. `en`, `zh-CN`. */
  code: string;
  /** Name of the language in that language, e.g. `简体中文`. */
  label: string;
};

export type I18nV1 = {
  methods: {
    getLocale: { params: Record<string, never>; result: { locale: string } };
    /** Asks the shell to switch language for the whole app. `INVALID_PARAMS` if unsupported. */
    setLocale: { params: { locale: string }; result: { locale: string } };
    listLocales: { params: Record<string, never>; result: { locales: LocaleOption[] } };
  };
  events: {
    localeChanged: { locale: string };
  };
};

export const I18N_V1: CapabilityDefinition = {
  id: "i18n@1",
  methods: ["getLocale", "setLocale", "listLocales"],
  events: ["localeChanged"],
};
