import {
  prepareRequest,
  type DocumentTransport,
  RELEASE_DIGEST,
  RELEASE_HEADER,
  RELEASE_META,
} from "../../../registry/release.ts";

const releaseKey = Symbol.for("od.shell.release.v1");
type ReleaseState = { listeners: Set<() => void>; mismatch: boolean };

function releaseState() {
  const scope = globalThis as typeof globalThis & { [releaseKey]?: ReleaseState };
  return (scope[releaseKey] ??= { listeners: new Set<() => void>(), mismatch: false });
}

function notify(listener: () => void) {
  try {
    listener();
  } catch {
    console.warn("[od-shell-sdk] Release observer failed");
  }
}

/** Observes release mismatches seen by this SDK instance, including during shell startup. */
export function subscribeReleaseMismatch(listener: () => void): () => void {
  const { listeners, mismatch } = releaseState();
  listeners.add(listener);
  if (mismatch) notify(listener);
  return () => listeners.delete(listener);
}

/** Sends the document's release ID on same-origin gateway requests. */
export function shellFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetchWithRelease(fetch, input, init);
}

async function fetchWithRelease(
  send: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const prepared = (globalThis.document as DocumentTransport | undefined)?.[prepareRequest]?.(
    input,
    init,
  );
  if (prepared) [input, init] = prepared;
  const digest =
    typeof document === "undefined"
      ? null
      : document.querySelector<HTMLMetaElement>(`meta[name="${RELEASE_META}"]`)?.content;
  const url = input instanceof Request ? input.url : String(input);
  if (
    !digest ||
    !RELEASE_DIGEST.test(digest) ||
    !URL.canParse(url, document.baseURI) ||
    new URL(url, document.baseURI).origin !== window.location.origin
  ) {
    return send(input, init);
  }
  const mode = init?.mode ?? (input instanceof Request ? input.mode : undefined);
  if (mode === "no-cors") return send(input, init);

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set(RELEASE_HEADER, digest);
  const response = await send(input, { ...init, headers, mode: "same-origin" });
  const release = response.headers.get(RELEASE_HEADER);
  if (release && release !== digest && RELEASE_DIGEST.test(release)) {
    const state = releaseState();
    state.mismatch = true;
    for (const listener of state.listeners) notify(listener);
  }
  return response;
}
