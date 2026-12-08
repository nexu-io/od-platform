import { useEffect } from "react";
import { useLocation } from "react-router";
import { useShell } from "./context.ts";

export function useShellView({
  route,
  section,
  ready = true,
}: {
  route: string;
  section?: string | undefined;
  ready?: boolean;
}) {
  const { viewProbe } = useShell();
  const { pathname, search, hash } = useLocation();
  const href = pathname + search + hash;
  useEffect(() => {
    if (!viewProbe) return;
    viewProbe.report("shell", href, ready ? { route, params: section ? { section } : {} } : null);
    return () => viewProbe.report("shell", href, null);
  }, [viewProbe, href, route, section, ready]);
}

export function ShellView(props: Parameters<typeof useShellView>[0]) {
  useShellView(props);
  return null;
}
