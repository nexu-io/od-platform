import { isRecord } from "../../../registry/motion-delivery.ts";

const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const errors = new Map<number, string>([
  [400, "INVALID_REQUEST"],
  [401, "UNAUTHORIZED"],
  [403, "FORBIDDEN"],
  [404, "NOT_FOUND"],
  [408, "REQUEST_TIMEOUT"],
  [409, "CONFLICT"],
  [413, "PAYLOAD_TOO_LARGE"],
  [415, "UNSUPPORTED_MEDIA_TYPE"],
  [422, "VALIDATION_ERROR"],
  [429, "RATE_LIMITED"],
  [502, "BAD_GATEWAY"],
  [503, "AUTH_UNAVAILABLE"],
  [504, "GATEWAY_TIMEOUT"],
]);
const domainCodes = new Set([
  "INVALID_ARGUMENT",
  "GAME_TUNING_INVALID_INPUT",
  "GAME_TUNING_READ_ONLY",
  "GAME_TUNING_NOT_CONFIGURED",
  "GAME_TUNING_TOO_LARGE",
  "VALIDATION_ERROR",
  "REVISION_CONFLICT",
  "revision_conflict",
  "VERSION_CONFLICT",
  "RATE_LIMIT_EXCEEDED",
  "RATE_LIMITED",
]);

export function failure(status: number) {
  const code = errors.get(status) ?? "REQUEST_FAILED";
  return Response.json({ code, error: code }, { status, headers });
}

export function ownerMismatch(code: "account_mismatch" | "workspace_mismatch") {
  return Response.json({ code, error: code }, { status: 403, headers });
}

export const jsonMedia = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu;

export async function boundedJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body || !jsonMedia.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      try {
        if (chunk.done) return JSON.parse(text + decoder.decode());
        bytes += chunk.value.byteLength;
        if (bytes > limit) return;
        text += decoder.decode(chunk.value, { stream: true });
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof TypeError) return;
        throw error;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function conflictFields(value: Record<string, unknown>) {
  const result: Record<string, string | null> = {};
  for (const key of ["currentRevision", "expectedRevision", "currentVersionId", "shelfRevision"]) {
    const field = value[key];
    if (typeof field === "string" && /^[\w.:-]{1,128}$/u.test(field)) result[key] = field;
    if (key === "currentVersionId" && field === null) result[key] = null;
  }
  return result;
}

export async function gameResult(response: Response) {
  const { status } = response;
  if ((status >= 300 && status < 400) || (status >= 500 && status !== 503)) {
    void response.body?.cancel().catch(() => undefined);
    return failure(502);
  }
  const data = await boundedJson(response, response.ok ? 16 * 1024 * 1024 : 65536);
  if (response.ok && data !== undefined) return Response.json(data, { status, headers });
  if (!isRecord(data)) return failure(502);
  if (status === 503 && data.code === "AUTH_UNAVAILABLE") return failure(503);
  if (status < 400 || status >= 500) return failure(502);
  const conflict = status === 409;
  const code =
    typeof data.code === "string" && domainCodes.has(data.code)
      ? data.code
      : (errors.get(status) ?? "REQUEST_FAILED");
  const message = conflict
    ? "The game changed. Reload before saving."
    : status === 429
      ? "Try again later."
      : status === 400 || status === 422
        ? "Check the submitted game data."
        : "Game request failed.";
  return Response.json(
    {
      code,
      error: message,
      message,
      ...(conflict && conflictFields(data)),
      ...(conflict && isRecord(data.details) && { details: conflictFields(data.details) }),
    },
    { status, headers },
  );
}
