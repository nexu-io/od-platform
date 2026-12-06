interface Credential {
  credential?: string;
  select_by?: string;
}

interface PromptMoment {
  isDisplayed?(): boolean;
  isNotDisplayed?(): boolean;
  isSkippedMoment?(): boolean;
  isDismissedMoment?(): boolean;
  getNotDisplayedReason?(): string;
  getSkippedReason?(): string;
  getDismissedReason?(): string;
}

interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    auto_select: boolean;
    cancel_on_tap_outside: boolean;
    callback(response: Credential): void;
  }): void;
  prompt(callback: (moment: PromptMoment) => void): void;
  cancel?(): void;
  disableAutoSelect?(): void;
}

function identity() {
  return (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts
    ?.id;
}

const scriptUrl = "https://accounts.google.com/gsi/client";

export function loadGoogleIdentity(signal: AbortSignal): Promise<GoogleIdentity | undefined> {
  const loaded = identity();
  if (loaded || signal.aborted) return Promise.resolve(loaded);
  return new Promise((resolve) => {
    const script = document.createElement("script");
    const onLoad = () => finish(identity());
    const onFailure = () => finish();
    const timer = setTimeout(onFailure, 5000);
    function finish(api?: GoogleIdentity) {
      clearTimeout(timer);
      signal.removeEventListener("abort", onFailure);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onFailure);
      if (!api) script.remove();
      resolve(api);
    }
    script.src = scriptUrl;
    script.async = true;
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onFailure);
    signal.addEventListener("abort", onFailure, { once: true });
    document.head.append(script);
  });
}

export function disableGoogleAutoSelect() {
  identity()?.disableAutoSelect?.();
}
