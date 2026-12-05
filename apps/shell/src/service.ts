import { isInAppPath } from "@opendesignai/contracts";

export function serviceEndpoint(prefix: string | undefined, path: string) {
  if (!prefix || !isInAppPath(prefix) || /[?#]/.test(prefix)) return;
  return `${prefix.replace(/\/+$/u, "")}/${path}`;
}

export async function readResponse(response: Response | null): Promise<unknown> {
  try {
    return await response?.json();
  } catch {
    return null;
  }
}

export async function requestService(
  url: string | undefined,
  init: RequestInit = {},
  send: typeof fetch = fetch,
) {
  if (!url) return null;
  const timeout = AbortSignal.timeout(15_000);
  try {
    return await send(url, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch {
    return null;
  }
}
