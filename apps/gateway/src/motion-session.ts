import { isRecord, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import type { GatewayRegistry } from "./registry.ts";
import type { SessionIdentity } from "./statistics-consent.ts";

function configuredSession(registry: GatewayRegistry) {
  const product = registry.products.find(({ name }) => name === MOTION_PRODUCT);
  const name = registry.sharedSessionCookies?.[MOTION_PRODUCT];
  if (!product?.serviceUrl || !name) return;
  const url = new URL(product.serviceUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/auth/me`;
  url.search = "";
  url.hash = "";
  return { url, name };
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

async function limitedIdentity(response: Response) {
  if (
    response.status !== 200 ||
    !response.headers.get("content-type")?.startsWith("application/json") ||
    !response.body
  ) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 65_536) return;
      body += decoder.decode(chunk.value, { stream: true });
    }
    const value: unknown = JSON.parse(body + decoder.decode());
    if (
      isRecord(value) &&
      value.authenticated === true &&
      value.authMode === "oidc" &&
      value.authMethod === "session_cookie" &&
      isRecord(value.user) &&
      validId(value.user.id)
    )
      return {
        localId: value.user.id,
        accountId: validId(value.user.appUserId) ? value.user.appUserId : undefined,
      };
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

const cookieName = (part: string) => part.split("=", 1)[0]?.trim() ?? "";

export function motionSessionIdentity(registry: GatewayRegistry, send = fetchWithHost) {
  const configured = configuredSession(registry);
  const otherNames = new Set(
    Object.values(registry.sharedSessionCookies ?? {}).filter((name) => name !== configured?.name),
  );
  const prefixes = Object.values(registry.isolatedSessionCookiePrefixes ?? {});
  return async (
    request: Request,
    recognizeAnonymous = false,
  ): Promise<SessionIdentity | undefined> => {
    if (!configured) return;
    const raw = request.headers.get("cookie") ?? "";
    if (raw.length > 8192) return;
    const parts = raw
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    if (
      recognizeAnonymous &&
      (request.headers.has("authorization") ||
        parts.some((part) => {
          const name = cookieName(part);
          return otherNames.has(name) || prefixes.some((prefix) => name.startsWith(prefix));
        }))
    )
      return;
    const cookies = parts.filter((part) => cookieName(part) === configured.name);
    if (!cookies.length) return recognizeAnonymous ? { kind: "anonymous" } : undefined;
    const cookie = cookies[0];
    if (
      cookies.length !== 1 ||
      !cookie?.startsWith(configured.name + "=") ||
      cookie.length <= configured.name.length + 1
    )
      return;
    const response = await send(
      new Request(configured.url, {
        headers: { host: "apps-test.powerformer.net", cookie, accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(1_000)]),
      }),
    );
    const identity = await limitedIdentity(response);
    const id = recognizeAnonymous ? identity?.accountId : identity?.localId;
    return id ? { kind: "account", id } : undefined;
  };
}
