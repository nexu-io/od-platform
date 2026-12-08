import { subscribeReleaseMismatch } from "@opendesignai/shell-sdk";
import type { Shell } from "../shell.ts";

const reloadKey = "release-reload";
const reloadCooldownMs = 30_000;

export function watchReleaseMismatch(shell: Shell, report: () => void, win: Window = window) {
  let mismatch = false;
  let reported = false;
  const unsubscribe = subscribeReleaseMismatch(() => {
    mismatch = true;
    if (reported) return;
    reported = true;
    report();
  });
  let from = shell.history.href();
  const stopWatchingHistory = shell.history.subscribe(() => {
    const to = shell.history.href();
    if (from === to) return;
    from = to;
    if (!mismatch) return;
    const mounted = shell.sessions.mounted();
    if (mounted && shell.guards.get(mounted)) return;

    const now = Date.now();
    try {
      const previous = Number(shell.storage.get(reloadKey, "session"));
      if (previous > now - reloadCooldownMs && previous <= now) return;
      shell.storage.set(reloadKey, String(now), "session");
    } catch {
      // fail-open: stay on the current release when a reload cannot be rate-limited.
      return;
    }
    mismatch = false;
    win.location.reload();
  });
  return () => {
    unsubscribe();
    stopWatchingHistory();
  };
}
