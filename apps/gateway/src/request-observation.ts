import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import { matchedRoute, routeIntent } from "./request-routes.ts";

type GatewayContext = Context<{ Bindings: HttpBindings }>;
type Routing = ReturnType<typeof matchedRoute>;

interface RequestFacts {
  route: Routing;
  intent: ReturnType<typeof routeIntent>;
  upstreamStatus: number | null;
}

const pending = new WeakMap<ServerResponse, RequestFacts>();
const noMatch = matchedRoute("", 404, false);
const methods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "CONNECT",
  "TRACE",
]);

export function noteGatewayIngress(c: GatewayContext) {
  const facts = c.env?.outgoing && pending.get(c.env.outgoing);
  if (facts) facts.intent = routeIntent(c.req.path, c.req.method);
}

export function noteGatewayRoute(c: GatewayContext, started = false) {
  const facts = c.env?.outgoing && pending.get(c.env.outgoing);
  if (!facts) return;
  const match = matchedRoutes(c).at(c.req.routeIndex);
  if (!match || (["*", "/*"].includes(match.path) && match.method === "ALL")) return;
  facts.route = matchedRoute(
    match.path,
    started ? 200 : c.res.status,
    !started && (c.res.headers.get("Content-Type")?.startsWith("text/html") ?? false),
  );
}

export function noteUpstreamResponse(c: GatewayContext, status: number) {
  const facts = c.env?.outgoing && pending.get(c.env.outgoing);
  if (facts) facts.upstreamStatus = status;
}

export function observeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  release: string | undefined,
) {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const requestId = randomUUID();
  const target = request.url ?? "";
  const path = target.startsWith("/")
    ? (target.split("?", 1)[0] ?? "")
    : (URL.parse(target)?.pathname ?? "");
  const facts: RequestFacts = {
    route: noMatch,
    upstreamStatus: null,
    intent: routeIntent(path, request.method),
  };
  pending.set(response, facts);

  let done = false;
  function complete(outcome: "completed" | "aborted" | "stream_error") {
    if (done) return;
    done = true;
    pending.delete(response);
    const status = response.headersSent ? response.statusCode : null;
    console.log(
      JSON.stringify({
        schema_version: 1,
        event: "http_request_completed",
        env: "test",
        service: "od-gateway",
        host_group: "gateway",
        release: release ?? null,
        timestamp: new Date().toISOString(),
        request_started_at: startedAt,
        request_id: requestId,
        ...facts.intent,
        ...facts.route,
        method: methods.has(request.method ?? "") ? request.method : "other",
        status,
        upstream_status: facts.upstreamStatus,
        outcome,
        duration_ms: performance.now() - started,
        error_origin:
          status !== null && status >= 400
            ? facts.upstreamStatus === status
              ? "upstream"
              : "gateway"
            : outcome === "completed"
              ? "none"
              : "unknown",
        client_type: "unknown",
        client_evidence: "unknown",
        classification_conflict: false,
        bot_signal: "unavailable",
        auth_state: "unknown",
        auth_kind: "unknown",
        identity_coverage: "not_collected",
        cf_ray: null,
        alb_trace: null,
        trace_id: null,
      }),
    );
  }
  response.once("finish", () => complete("completed"));
  response.once("close", () => complete(response.writableFinished ? "completed" : "aborted"));
  response.once("error", () => complete("stream_error"));
}
