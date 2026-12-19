import { isRecord } from "../../../registry/motion-delivery.ts";
import { expectedAccount } from "../../../registry/studio.ts";
import { readIdentity, upstreamHeaders } from "./game-oidc.ts";
import { boundedJson, failure } from "./game-session-response.ts";
import type { laneCookies } from "./lane-cookies.ts";

export async function endStudioSession(
  request: Request,
  service: string,
  jar: NonNullable<ReturnType<typeof laneCookies>>,
  send: (request: Request) => Promise<Response>,
) {
  const url = new URL(request.url);
  const expected = request.headers.get(expectedAccount);
  if (!expected || expected.length > 512 || url.search || request.method !== "POST")
    return failure(400);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
  async function current() {
    const user = await readIdentity(send, service, jar.session, signal, url.host);
    if (!(user instanceof Response)) return user.account;
    if (user.status !== 401) throw new Error("Unverified session");
    return null;
  }
  try {
    const owner = jar.present ? await current() : null;
    if (owner && encodeURIComponent(owner) !== expected) return failure(409);
    const headers = upstreamHeaders(jar.all, undefined, url.host);
    headers.set("origin", url.origin);
    headers.set("sec-fetch-site", "same-origin");
    const response = await send(
      new Request(service + "/auth/logout", {
        method: "POST",
        headers,
        signal,
        redirect: "manual",
      }),
    );
    const body = await boundedJson(response, 4096);
    if (
      response.status !== 200 ||
      !isRecord(body) ||
      body.ok !== true ||
      (owner && (await current()))
    )
      return failure(503);
    // A delayed Set-Cookie could clear a newer sign-in. Only revoke the captured session server-side.
    return Response.json({ ok: true }, { headers: { "cache-control": "private, no-store" } });
  } catch {
    return failure(503);
  }
}
