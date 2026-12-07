import { createContext, useContext, useSyncExternalStore } from "react";
import { formatShellMessage } from "../i18n/messages.ts";
import type { Shell } from "../shell.ts";
import type { createTheme } from "../styles/theme.ts";

export const ShellContext = createContext<Shell | null>(null);
export const DocumentContext = createContext<"initial" | "active" | null>(null);
export const ThemeContext = createContext<ReturnType<typeof createTheme> | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell() outside the shell");
  return shell;
}

export function useShellLanguage() {
  const { i18n } = useShell();
  const { locale, messages } = useSyncExternalStore(
    i18n.subscribe,
    i18n.getSnapshot,
    i18n.getSnapshot,
  );
  return {
    locale,
    t: (key: string, values?: Record<string, string | number>) =>
      formatShellMessage(messages, key, values),
  };
}

/**
 * The address bar's pathname. Inside a product the shell's router lags behind (it does not hear
 * the product router's pushes), so shell UI reads the location from the history coordinator.
 */
export function useBrowserPathname(): string {
  const { history } = useShell();
  const href = useSyncExternalStore(history.subscribe, history.href, history.href);
  return new URL(href, "https://shell.invalid").pathname;
}
