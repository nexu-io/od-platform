import { isInAppPath } from "@opendesignai/contracts";
import { shellFetch } from "@opendesignai/shell-sdk";

import { serviceEndpoint as resolveServiceEndpoint } from "../../../registry/service-endpoint.ts";

export function serviceEndpoint(prefix: string | undefined, path: string) {
  return resolveServiceEndpoint(prefix, path, isInAppPath);
}

export async function readResponse(response: Response | null): Promise<unknown> {
  try {
    return await response?.json();
  } catch {
    // fail-open: callers handle unreadable bodies as missing service data.
    return null;
  }
}

export async function requestService(
  url: string | undefined,
  init: RequestInit = {},
  send: typeof fetch = shellFetch,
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
    // fail-open: callers use the same unavailable state for offline and cancelled requests.
    return null;
  }
}
