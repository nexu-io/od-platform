import { StrictMode, useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { StreamHydration } from "../ssr/slots.ts";
import type { Shell } from "../shell.ts";
import type { createTheme } from "../styles/theme.ts";
import { DocumentContext, ShellContext, ThemeContext } from "./context.ts";
import { LeaveDialog, type createLeavePrompt } from "./LeaveDialog.tsx";

const subscribe = () => () => {};

export function ShellApp({
  shell,
  theme,
  leavePrompt,
  children,
  prototype,
  hydrating,
  onHydrated,
  streamHydration,
}: {
  shell: Shell;
  theme: ReturnType<typeof createTheme> | null;
  leavePrompt: ReturnType<typeof createLeavePrompt>;
  children: ReactNode;
  prototype: boolean;
  hydrating: boolean;
  onHydrated?: () => void;
  streamHydration?: StreamHydration;
}) {
  const serverSnapshot = useSyncExternalStore(
    streamHydration?.subscribe ?? subscribe,
    streamHydration?.pending ?? (() => false),
    () => true,
  );
  const initial = serverSnapshot && hydrating;
  useEffect(() => {
    if (!initial) onHydrated?.();
  }, [initial, onHydrated]);
  return (
    <StrictMode>
      <ShellContext value={shell}>
        <ThemeContext value={theme}>
          <DocumentContext value={prototype ? (initial ? "initial" : "active") : null}>
            {children}
          </DocumentContext>
        </ThemeContext>
        <LeaveDialog prompt={leavePrompt} />
      </ShellContext>
    </StrictMode>
  );
}
