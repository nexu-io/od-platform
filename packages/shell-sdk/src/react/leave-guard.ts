import { hostErr, type ChromeV1, type HostInvokeResult } from "@opendesignai/contracts";
import { useEffect, useEffectEvent, useId } from "react";
import { useShellBinding } from "./binding.ts";

const noShell = async (): Promise<HostInvokeResult<null>> =>
  hostErr("UNSUPPORTED", "useLeaveGuard requires a ShellProvider to confirm a leave request");

export function useLeaveGuard(
  message: string | null | undefined,
  options: {
    onLeave: (request: ChromeV1["events"]["leaveRequested"]) => void | Promise<void>;
  },
): (requestId: string) => Promise<HostInvokeResult<null>> {
  const guards = useShellBinding()?.guards;
  const id = useId();
  const onLeave = useEffectEvent(options.onLeave);
  useEffect(() => {
    if (!guards || !message) return undefined;
    return guards.register(id, message, (request) => onLeave(request));
  }, [guards, id, message]);
  return guards?.confirm ?? noShell;
}
