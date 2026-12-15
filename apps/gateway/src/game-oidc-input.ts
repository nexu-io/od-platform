import mount from "../../../registry/game-mount.json" with { type: "json" };
import { isRecord } from "../../../registry/motion-delivery.ts";
import { boundedJson, failure } from "./game-session-response.ts";

const assetActions = new Set(["list", "get", "generate", "status", "retry_save", "cancel"]);

export async function gameInput(target: string, request: Request, signal: AbortSignal) {
  const assets = target === "/motion-api/phase1/call";
  if (!assets && target !== "/cloud-api/games/random-trial") return request.body;
  if (!request.body) return failure(400);
  const limit = assets ? 1024 * 1024 : 65536;
  if (Number(request.headers.get("content-length")) > limit) return failure(413);
  const stream = request.body.pipeThrough(new TransformStream(), { signal });
  const data = await boundedJson(new Response(stream, { headers: request.headers }), limit);
  if (!isRecord(data)) return failure(400);
  if (!assets) return JSON.stringify(data);
  const { name, channel, arguments: args } = data;
  if (
    name !== mount.assetTool ||
    channel !== "gui" ||
    !isRecord(args) ||
    typeof args.action !== "string" ||
    !assetActions.has(args.action)
  )
    return failure(403);
  return JSON.stringify({ name, channel, arguments: args });
}
