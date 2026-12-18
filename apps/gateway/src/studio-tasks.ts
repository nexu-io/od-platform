import { isRecord } from "../../../registry/motion-delivery.ts";
import { studioOwnerHeader, taskOwner, taskPath } from "../../../registry/studio-sidebar.ts";
import { readIdentity, upstreamHeaders } from "./game-oidc.ts";
import { boundedJson, failure } from "./game-session-response.ts";
import { laneCookies } from "./lane-cookies.ts";

export async function studioTaskList(
  request: Request,
  services: { service: string; motion: string },
  send: (request: Request) => Promise<Response>,
) {
  const game = laneCookies(request.headers, false);
  const motion = laneCookies(request.headers, true);
  if (!game?.present || !motion?.present) return failure(401);
  const expected = request.headers.get(studioOwnerHeader);
  if (!expected) return failure(403);
  const host = new URL(request.url).host;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
  async function verify() {
    const [owner, current] = await Promise.all([
      readIdentity(send, services.service, game!.session, signal, host),
      readIdentity(send, services.motion, motion!.session, signal, host),
    ]);
    if (
      owner instanceof Response ||
      current instanceof Response ||
      owner.account !== current.account ||
      owner.workspace !== current.workspace ||
      expected !== taskOwner(current.account, String(current.value.activeWorkspaceId))
    )
      return;
    return owner.workspace;
  }
  async function list() {
    try {
      const result = await send(
        new Request(services.service + taskPath, {
          headers: upstreamHeaders(game!.session, undefined, host),
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        }),
      );
      if (result.status !== 200) {
        await result.body?.cancel();
        return failure(result.status >= 500 || [408, 429].includes(result.status) ? 502 : 403);
      }
      const data = await boundedJson(result, 4 * 1024 * 1024);
      return isRecord(data) && Array.isArray(data.conversations) ? data : failure(502);
    } catch {
      return failure(502);
    }
  }
  try {
    const workspace = await verify();
    if (!workspace) return failure(403);
    const data = await list();
    if ((await verify()) !== workspace) return failure(403);
    if (data instanceof Response) return data;
    return Response.json(
      { conversations: data.conversations },
      {
        headers: {
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  } catch {
    return failure(503);
  }
}
