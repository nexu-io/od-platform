import { createHash, randomUUID } from "node:crypto";
import { overlayOrigin } from "../../../registry/ogsd-game.ts";
import { gameOrigin } from "./game-session-request.ts";
import { projectIdentity, sessionCookie } from "./game-session-motion.ts";
import { failure } from "./game-session-response.ts";
import { signingKey, inWindow, assertion } from "./product-assertion.ts";

const bound = [
  "content-type",
  "x-od-workspace-id",
  "x-od-workspace-member-id",
  "x-archive-upload-token",
  "x-od-console-intent",
  "range",
  "if-match",
  "if-none-match",
  "idempotency-key",
];
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("base64url");
const now = () => Math.floor(Date.now() / 1000);

function selected(query: URLSearchParams, name: string, field: string | null) {
  const value = query.get(name);
  if (field !== null && value !== null && value !== field) return;
  const id = field ?? value;
  if (id === null) return "";
  if (/^[\w-]{1,128}$/u.test(id)) return id;
}

type Input = {
  cookie: string[] | undefined;
  lookup: (cookie: string) => Promise<unknown>;
  method: string;
  target: string;
  bytes: Buffer | (() => Promise<Buffer | Response>);
  incoming: Headers;
};

export function designIssuer(
  settings: Parameters<typeof signingKey>[0],
  site: string | undefined,
  deployment: string,
  localOrigin?: string,
) {
  const local =
    site === "local" &&
    !deployment &&
    localOrigin &&
    /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/u.test(localOrigin) &&
    URL.parse(localOrigin)?.origin === localOrigin;
  if (
    !local &&
    (deployment !== "test" ||
      (site !== "fixed-test" && site !== "shared-test") ||
      localOrigin !== undefined)
  )
    throw new Error("Invalid Design signing site");
  const origin =
    local && localOrigin ? localOrigin : site === "fixed-test" ? gameOrigin : overlayOrigin;
  const config = signingKey(settings, "Design");
  const iss = "od-platform:" + site + ":design";
  const aud = "open-design:" + site + ":cloud-api";
  async function issue({ cookie: values, lookup, method, target, bytes: input, incoming }: Input) {
    const cookie = sessionCookie(values);
    if (cookie instanceof Response) return cookie;
    if (!cookie || !inWindow(config, now())) return failure(401);
    const write = method !== "GET" && method !== "HEAD";
    if ((write || incoming.has("origin")) && incoming.get("origin") !== origin) return failure(403);
    if (!target.startsWith("/") || target.startsWith("//")) return failure(400);
    const url = URL.parse(target, origin);
    if (!url || url.pathname.includes("//")) return failure(400);
    const query = url.searchParams;
    if (
      !/^(?:GET|HEAD|PUT|POST|PATCH|DELETE)$/u.test(method) ||
      url.origin !== origin ||
      target !== url.pathname + url.search ||
      query.size !== new Set(query.keys()).size ||
      incoming.has("x-od-design-assertion") ||
      incoming.has("content-encoding")
    )
      return failure(400);
    const wid = selected(query, "workspaceId", incoming.get("x-od-workspace-id"));
    const mid = selected(query, "workspaceMemberId", incoming.get("x-od-workspace-member-id"));
    if (wid === undefined || mid === undefined) return failure(400);
    const headers = new Headers();
    for (const name of bound) {
      const value = incoming.get(name);
      if (value === null) continue;
      if (
        !value ||
        /[^ -~]/u.test(value) ||
        (name === "x-archive-upload-token" &&
          !/^\/api\/workspaces\/[\w-]+\/archives\//u.test(url.pathname))
      )
        return failure(400);
      headers.set(name, value);
    }
    if (write) headers.set("origin", origin);
    const data = await lookup(cookie);
    if (data instanceof Response) return data;
    const readOnlyAction =
      (method === "POST" && url.pathname === "/auth/logout") ||
      (method === "PUT" && url.pathname === "/api/workspace/active");
    const identity = projectIdentity(data, write && !readOnlyAction);
    if (identity instanceof Response) return identity;
    if (wid && wid !== identity.wid) return failure(403);
    const workspace = /^\/api\/(?:design\/)?workspaces\/([^/]+)(?:\/|$)/u.exec(url.pathname);
    if (workspace && workspace[1] !== identity.wid) return failure(403);
    if (!inWindow(config, now())) return failure(401);
    const bytes = typeof input === "function" ? await input() : input;
    if (bytes instanceof Response) return bytes;
    if (!write && bytes.length) return failure(400);
    const iat = now();
    if (!inWindow(config, iat)) return failure(401);
    const token = assertion(config, "od-design-test+jwt", {
      iss,
      aud,
      ...identity,
      mid,
      sid: digest(JSON.stringify([iss, identity.sub, cookie])),
      iat,
      exp: iat + 30,
      jti: randomUUID(),
      method,
      target,
      origin: write ? origin : "",
      body: digest(bytes),
      headers: digest(JSON.stringify(bound.map((name) => headers.get(name) ?? ""))),
    });
    if (token.length > 4096) return failure(400);
    headers.set("x-od-design-assertion", token);
    return headers;
  }
  return { site, origin, issue, fingerprint: config.fingerprint };
}
