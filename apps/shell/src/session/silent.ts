import { studioSettings, type StudioApp } from "../../../../registry/studio.ts";

export function silentStudioSignIn(app: StudioApp, signal: AbortSignal) {
  const auth = studioSettings(app).services.auth;
  const complete = auth + "/silent-complete";
  const params = new URLSearchParams({
    returnTo: complete,
    prompt: "none",
    hook_id: "silent_sync",
  });
  return silentSignIn(auth + "/login?" + params, signal, complete);
}

export const silentTimeout = Symbol("silentTimeout");

export function silentSignIn(
  url: string,
  signal: AbortSignal,
  complete?: string,
  timeoutMs = 5000,
): Promise<string | undefined | typeof silentTimeout> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.title = "OpenDesign session sync";
    frame.setAttribute("aria-hidden", "true");
    const finish = (result?: string | typeof silentTimeout) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      frame.remove();
      resolve(result);
    };
    const cancel = () => finish();
    const timer = setTimeout(() => finish(silentTimeout), timeoutMs);
    signal.addEventListener("abort", cancel, { once: true });
    frame.addEventListener("load", () => {
      if (!complete) return finish();
      try {
        const landing = frame.contentWindow?.location;
        if (landing?.origin === location.origin && landing.pathname === complete)
          finish(new URLSearchParams(landing.search).get("od_sso") ?? undefined);
      } catch {
        // fail-open: A cross-origin redirect is not completion. The deadline triggers a fresh probe.
      }
    });
    frame.src = url;
    document.body.appendChild(frame);
  });
}
