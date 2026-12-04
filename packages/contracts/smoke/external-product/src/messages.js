// The product's own message catalog: its copy for each language it supports, read by key.
// The lint config treats this file as the product's i18n catalog and exempts it from
// od/no-cjk-literal (`.oxlintrc.json`, reason in docs/harness.md).

/** Messages by BCP 47 language subtag. */
export const MESSAGES = new Map([
  ["en", { greeting: "Hello, Acme" }],
  ["zh", { greeting: "你好，Acme" }],
]);
