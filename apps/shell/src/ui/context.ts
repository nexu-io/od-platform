import { createContext, useContext, useSyncExternalStore } from "react";
import type { Shell } from "../shell.ts";

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell() outside the shell");
  return shell;
}

/**
 * The address bar's pathname. Inside a product the shell's router lags behind (it does not hear
 * the product router's pushes), so shell UI reads the location from the history coordinator.
 */
export function useBrowserPathname(): string {
  const { history } = useShell();
  const href = useSyncExternalStore(history.subscribe, history.href);
  return new URL(href, "https://shell.invalid").pathname;
}
