import type { ShellLocale } from "../../../../registry/shell-locales.ts";

export type ShellMessages = Readonly<Record<string, string>>;

const dictionaries = import.meta.glob<{ shell: ShellMessages }>("./locales/*.json", {
  import: "default",
});

export async function loadShellMessages(locale: ShellLocale): Promise<ShellMessages | undefined> {
  try {
    return (await dictionaries[`./locales/${locale}.json`]?.())?.shell;
  } catch {
    // fail-open: the shell can render source copy without a catalog.
    return undefined;
  }
}

export function formatShellMessage(
  messages: ShellMessages | undefined,
  key: string,
  values?: Record<string, string | number>,
): string {
  const text = messages && Object.hasOwn(messages, key) ? (messages[key] ?? key) : key;
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (placeholder: string, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}
