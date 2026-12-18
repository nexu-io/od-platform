import { isInAppPath, type SignInRequest } from "@opendesignai/contracts";
import type { MotionMount } from "../../../../registry/shell-mount.ts";
import type { createTracking } from "../tracking/tracking.ts";
import type { sessionApi } from "./api.ts";
import { motionReturn } from "./mounted-session.ts";
import { gameReturn } from "./ogsd.ts";
import { silentSignIn } from "./silent.ts";

export function silentSync(api: ReturnType<typeof sessionApi>, signal: AbortSignal) {
  if (!api.silentComplete || typeof document === "undefined" || window.parent !== window) return;
  const url = api.loginUrl(
    new URLSearchParams({
      returnTo: api.silentComplete,
      prompt: "none",
      hook_id: "silent_sync",
    }),
  );
  if (url) return silentSignIn(url, signal);
}

export function signInParams(
  request: SignInRequest,
  destination: string,
  options: {
    mount?: MotionMount | undefined;
    ogsdGame?: boolean | undefined;
    tracking: ReturnType<typeof createTracking>;
  },
) {
  const params = new URLSearchParams({
    returnTo: options.mount
      ? motionReturn(destination, options.mount)
      : isInAppPath(destination)
        ? destination
        : "/",
    hook_id: request.hookId || "header_signin",
  });
  if (options.ogsdGame) params.set("returnTo", gameReturn(destination));

  if (request.entryId) params.set("entry_id", request.entryId);
  if (options.tracking.allowed()) params.set("device_id", options.tracking.getDeviceId());
  return params;
}

export const signInClick = {
  event: "ui_click",
  properties: {
    page_name: "settings",
    area: "account",
    element: "sign_in",
    hook_id: "header_signin",
  },
} as const;

export function signInReturn() {
  const url = new URL(location.href);
  const cancelled = url.searchParams.get("auth_cancelled") === "1";
  const suppress = cancelled || url.searchParams.get("od_onetap_suppress") === "1";
  if (suppress) {
    url.searchParams.delete("od_onetap_suppress");
    url.searchParams.delete("auth_cancelled");
    window.history.replaceState(window.history.state, "", url);
  }
  return { cancelled, suppress };
}
