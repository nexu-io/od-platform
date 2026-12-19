import { studioSettings, type StudioApp } from "../../../../registry/studio.ts";

export function studioSilentUrl(app: StudioApp) {
  const auth = studioSettings(app).services.auth;
  const complete = auth + "/silent-complete";
  const params = new URLSearchParams({
    returnTo: complete,
    prompt: "none",
    hook_id: "silent_sync",
  });
  return auth + "/login?" + params;
}

export function silentStudioSignIn(app: StudioApp, signal: AbortSignal, timeoutMs?: number) {
  return silentSignIn(
    studioSilentUrl(app),
    signal,
    studioSettings(app).services.auth + "/silent-complete",
    timeoutMs,
  );
}

export const silentTimeout = Symbol("silentTimeout");

export function silentSignIn(
  url: string,
  signal: AbortSignal,
  complete?: string,
  timeoutMs = 5000,
): Promise<string | undefined | typeof silentTimeout> {
  if (!complete) return navigateFrame(url, signal, timeoutMs);
  return navigateFrame(url, signal, timeoutMs, (landing, finish) => {
    if (landing?.origin === location.origin && landing.pathname === complete)
      finish(new URLSearchParams(landing.search).get("od_sso") ?? undefined);
  });
}

export async function syncAmrSession(base: string, signal: AbortSignal) {
  const result = await navigateFrame(base + "/sync", signal, 5000, (landing, finish) => {
    if (!landing || landing.origin !== location.origin) return finish("retry");
    // Game returns only result on the ticket-free completion page. Ignore every other parameter.
    const ok =
      landing.pathname === base + "/complete" &&
      new URLSearchParams(landing.search).get("result") === "ok";
    finish(ok ? "retry" : "skipped");
  });
  return result === "retry" || result === silentTimeout;
}

function navigateFrame(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
  loaded?: (landing: Location | null, finish: (result?: string) => void) => void,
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
      if (!loaded) return finish();
      const target = frame.contentWindow;
      if (!target) return;
      let landing: Location;
      try {
        landing = target.location;
        if (landing.protocol === "about:") return;
      } catch {
        return loaded(null, finish);
      }
      loaded(landing, finish);
    });
    frame.src = url;
    document.body.appendChild(frame);
  });
}
