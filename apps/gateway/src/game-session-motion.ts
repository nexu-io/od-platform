import session from "../../../registry/game-session.json" with { type: "json" };
import { isRecord } from "../../../registry/motion-delivery.ts";
import { boundedJson, failure } from "./game-session-response.ts";

const motionService = session.motionService;
export const testHost = "apps-test.powerformer.net";
export const sessionName = "om_session";
const roles = ["viewer", "editor", "admin", "owner"];
const projects = ["projects:read", "projects:write"];
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{1,128}$/u.test(value);

export function sessionCookie(values: string[] | undefined) {
  if (!values) return;
  const raw = values[0];
  if (values.length !== 1 || !raw || Buffer.byteLength(raw) > 8192) return failure(400);
  if (/,\s*om_session(?:\s*=|;|$)/u.test(raw)) return failure(401);
  let cookie: string | undefined;
  for (const pair of raw.split(";")) {
    const part = pair.trimStart();
    if (part.split("=", 1)[0]?.trim() !== sessionName) continue;
    if (cookie || !/^om_session=[A-Za-z0-9._~-]+$/u.test(part)) return failure(401);
    cookie = part;
  }
  return cookie;
}

export function projectIdentity(data: unknown, write: boolean) {
  if (!isRecord(data)) return failure(503);
  if (data.authenticated === false) return failure(401);
  if (
    data.authenticated !== true ||
    typeof data.authMode !== "string" ||
    typeof data.authMethod !== "string"
  )
    return failure(503);
  if (data.authMode !== "oidc" || data.authMethod !== "session_cookie") return failure(401);
  if (
    !isRecord(data.user) ||
    !identifier(data.user.appUserId) ||
    !Array.isArray(data.scopes) ||
    !data.scopes.every((scope) => typeof scope === "string") ||
    !Array.isArray(data.workspaces) ||
    !data.workspaces.every(isRecord) ||
    typeof data.role !== "string"
  )
    return failure(503);
  const matches = data.workspaces.filter((space) => space.id === data.activeWorkspaceId);
  const space = matches[0];
  if (
    typeof data.activeWorkspaceId !== "string" ||
    !data.activeWorkspaceId.trim() ||
    matches.length !== 1 ||
    !space
  )
    return failure(403);
  if (!identifier(space.externalWorkspaceId) || typeof space.role !== "string") return failure(503);
  const role = roles[Math.min(roles.indexOf(data.role), roles.indexOf(space.role))];
  const granted = new Set(data.scopes);
  const scopes = projects.filter((scope) => granted.has(scope));
  if (
    !role ||
    !scopes.includes("projects:read") ||
    (write && (role === "viewer" || !scopes.includes("projects:write")))
  )
    return failure(403);
  return { sub: data.user.appUserId, wid: space.externalWorkspaceId, role, scopes };
}

export async function validateMotion(
  cookie: string,
  write: boolean,
  signal: AbortSignal,
  send: (request: Request) => Promise<Response>,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
  try {
    const response = await send(
      new Request(motionService + "/auth/me", {
        headers: { host: testHost, cookie, accept: "application/json" },
        redirect: "manual",
        signal: deadline,
      }),
    );
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      return failure([401, 403].includes(response.status) ? 401 : 503);
    }
    const data = await boundedJson(response, 65536);
    return deadline.aborted ? failure(503) : projectIdentity(data, write);
  } catch {
    return failure(503);
  }
}
