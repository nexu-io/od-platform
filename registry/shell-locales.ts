import labels from "./shell-locales.json" with { type: "json" };

export type ShellLocale = keyof typeof labels;

export function isShellLocale(value: unknown): value is ShellLocale {
  return typeof value === "string" && Object.hasOwn(labels, value);
}

export const shellLocales = Object.keys(labels)
  .filter(isShellLocale)
  .map((code) => ({ code, label: labels[code] }));
