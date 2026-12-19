import type { AuthFailure, AuthFailureOutcome } from "@opendesignai/contracts";
import type { SessionView } from "./session-types.ts";

export function mountedFailure(
  { status, code }: AuthFailure,
  view: SessionView,
  mounted: boolean,
  game: boolean,
  guestMotion: boolean,
  revalidate: () => void,
  invalidate: () => void,
  pause: (() => boolean) | undefined,
): AuthFailureOutcome | undefined {
  const mismatch = status === 403 && (code === "account_mismatch" || code === "workspace_mismatch");
  if ((mounted && [401, 403, 503].includes(status)) || (game && mismatch)) {
    const expired = view.account.state === "signed-in";
    if (status === 403 && !mismatch) {
      revalidate();
      return { handled: false };
    }
    const guest = status === 401 && code === view.pair && guestMotion;
    if (!guest && (status !== 503 || !pause?.())) invalidate();
    return status === 503
      ? { handled: true, kind: "auth_unavailable" }
      : { handled: true, kind: "auth_required", sessionExpired: expired };
  }
}
