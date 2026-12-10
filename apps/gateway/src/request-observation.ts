import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "hono";
import { routePath } from "hono/route";
import { isPrPreviewHost } from "../../../registry/pr-preview.ts";
import { boundedProduct, matchedRoute, routeIntent, type SpecialRoute } from "./request-routes.ts";

type Outcome = "completed" | "aborted" | "stream_error";
interface RequestFacts {
  route: ReturnType<typeof matchedRoute>;
  intent: ReturnType<typeof routeIntent>;
  upstreamStatus: number | null;
  upstreamFailed: boolean;
  complete(outcome: Outcome): void;
}

const pending = new Map<ServerResponse, RequestFacts>();
const noMatch = matchedRoute("");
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

export function noteGatewayIngress(c: Context, html: () => boolean) {
  const facts = pending.get(c.env?.outgoing);
  if (facts) facts.intent = routeIntent(c.req.path, c.req.method, html());
}

export function noteGatewayRoute(c: Context, override?: SpecialRoute, product?: string) {
  const facts = pending.get(c.env?.outgoing);
  if (!facts) return;
  facts.route = matchedRoute(routePath(c), override);
  if (product) facts.intent.product = boundedProduct(product);
}

export function noteUpstreamResponse(c: Context, status: number | null) {
  const facts = pending.get(c.env?.outgoing);
  if (facts) {
    facts.upstreamStatus = status;
    facts.upstreamFailed = status === null;
  }
}

function hostGroup(host: string | undefined) {
  const url = URL.parse(`http://${host ?? ""}`);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    return "other";
  if (url.hostname === "apps-test.powerformer.net" || url.hostname === "apps.open-design.ai")
    return "apps";
  return isPrPreviewHost(url) ? "preview" : "other";
}

function closeOutcome(response: ServerResponse): Outcome {
  return response.errored ? "stream_error" : response.writableFinished ? "completed" : "aborted";
}

export function finishPendingRequests() {
  for (const [response, facts] of pending) facts.complete(closeOutcome(response));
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
  const host = hostGroup(request.headers.host);
  const facts: RequestFacts = {
    route: noMatch,
    upstreamStatus: null,
    upstreamFailed: false,
    intent: routeIntent(path, request.method),
    complete,
  };
  pending.set(response, facts);

  let done = false;
  function complete(outcome: Outcome) {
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
        host_group: host,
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
        error_origin: facts.upstreamFailed
          ? "upstream"
          : status !== null && status >= 400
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
  response.once("close", () => complete(closeOutcome(response)));
  response.once("error", () => complete("stream_error"));
}
