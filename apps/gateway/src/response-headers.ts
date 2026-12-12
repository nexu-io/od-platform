import type { HttpBindings } from "@hono/node-server";
import type { MiddlewareHandler } from "hono";
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { isPrPreviewHost, isPrPreviewPath } from "../../../registry/pr-preview.ts";

const HSTS = "Strict-Transport-Security";
const REPORT = "Content-Security-Policy-Report-Only";
const ANCESTORS = "frame-ancestors 'none'";
const RESTRICTED = `default-src 'none'; ${ANCESTORS}; base-uri 'none'; form-action 'none'`;
const IDENTITY = /^\/(?:auth|oauth|connect|login|__od\/session)(?:\/|$)/iu;
const API = /^\/(?:api|motion-api|mcp|__od|healthz|readyz)(?:\/|$)/iu;

function transportPolicy(headers: Headers, secure: boolean) {
  if (!secure) {
    headers.delete(HSTS);
    return;
  }
  const current = headers.get(HSTS) ?? "";
  const ages = current
    .split(";")
    .map((part) => part.trim())
    .filter((part) => /^max-age\b/iu.test(part));
  const age = /^max-age\s*=\s*(?:"(\d+)"|(\d+))$/iu.exec(ages[0] ?? "");
  if (current.includes(",") || ages.length !== 1 || !age || Number(age[1] ?? age[2]) < 300)
    headers.set(HSTS, "max-age=300");
}

function responsePolicy(url: URL, { status, headers }: Response, method: string) {
  const preview = isPrPreviewHost(url) || isPrPreviewPath(url.pathname);
  const identity = IDENTITY.test(url.pathname);
  const mime = headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  const document = mime === "text/html" || mime === "application/xhtml+xml";
  const api = API.test(url.pathname) || mime === "text/event-stream";
  const sensitive = preview || identity || headers.has("Set-Cookie") || Boolean(url.search);
  const error = status >= 400;

  headers.set("X-Content-Type-Options", "nosniff");
  if (sensitive) headers.set("Referrer-Policy", "no-referrer");
  else if (
    !["no-referrer", "same-origin", "strict-origin"].includes(headers.get("Referrer-Policy") ?? "")
  )
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (sensitive || document || (api && url.pathname !== CAMPAIGNS_PATH) || error)
    headers.set("Cache-Control", "private, no-store");
  if (document || identity || api || error || preview || method === "OPTIONS") {
    headers.set("X-Frame-Options", "DENY");
    if (!headers.get(REPORT)?.includes(ANCESTORS))
      headers.append(REPORT, document && !error ? ANCESTORS : RESTRICTED);
  }
}

export function responseHeaders(
  hosts: ReadonlySet<string>,
): MiddlewareHandler<{ Bindings: HttpBindings }> {
  return async (c, next) => {
    await next();
    const url = new URL(c.req.url);
    if (!hosts.has(url.hostname)) return;
    const socket = c.env?.incoming?.socket;
    const secure =
      url.protocol === "https:" &&
      (!socket || ("encrypted" in socket && socket.encrypted === true));
    transportPolicy(c.res.headers, secure);
    responsePolicy(url, c.res, c.req.method);
  };
}
