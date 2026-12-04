/**
 * The locales the fake host offers by default. `LocaleOption.label` is the name of the language
 * in that language (`i18n@1`), so the Chinese entry is written in Chinese: fixture data, not
 * copy. The lint config exempts this file, and only this file of the testing kit, from
 * od/no-cjk-literal (`.oxlintrc.json`, reason in docs/harness.md).
 */
import type { LocaleOption } from "../capabilities/i18n.ts";

/** A new list on every call, so a test that changes its host's locales affects no other test. */
export function defaultFakeLocales(): LocaleOption[] {
  return [
    { code: "en", label: "English" },
    { code: "zh-CN", label: "简体中文" },
  ];
}
