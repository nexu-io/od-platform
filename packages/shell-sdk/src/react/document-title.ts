import { useEffect } from "react";
import { useShellBinding } from "./binding.ts";

/**
 * Shows `title` as the page title while the calling component is mounted, through `chrome@1`
 * `setTitle`. Titles stack: the most recently set one shows, and when its component unmounts
 * the one below it shows again; with none left the shell's default title returns
 * (`setTitle({ title: null })`). An empty, null or undefined title sets nothing.
 *
 * Never writes `document.title` itself; outside a `ShellProvider` it does nothing.
 */
export function useRouteDocumentTitle(title: string | null | undefined): void {
  const shell = useShellBinding();
  useEffect(() => {
    if (!title || !shell) return undefined;
    return shell.titles.push(title);
  }, [title, shell]);
}
