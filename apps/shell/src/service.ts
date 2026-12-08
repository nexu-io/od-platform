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

// Content-addressed assets remain valid across releases, so do not use API release negotiation.
export async function readStaticAsset(url: string, send: typeof fetch = fetch) {
  try {
    const response = await send(url, {
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return await response.text();
  } catch {
    // fail-open: optional content-addressed assets must not trigger recovery or block the shell.
  }
}
