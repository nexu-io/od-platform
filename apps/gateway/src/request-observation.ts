import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Context } from "hono";
import { routePath } from "hono/route";
import {
  routeIntent,
  gatewayRouteContract,
  boundedProduct,
  matchedRoute,
  type SpecialRoute,
} from "./request-routes.ts";
import { statusBucket } from "./request-status.ts";
import { classifyClient } from "./client-classifier.ts";
import type { GatewayMetrics } from "./gateway-metrics.ts";
import type { VerifiedSession } from "./session-observation.ts";
import { isPrPreviewHost } from "../../../registry/pr-preview.ts";

type Outcome = "completed" | "aborted" | "stream_error";
interface RequestFacts {
  requestId: string;
  intent: ReturnType<typeof routeIntent>;
  client: ReturnType<typeof classifyClient>;
  route: ReturnType<typeof matchedRoute>;
  upstreamStatus: number | null;
  upstreamFailed: boolean;
  observeIdentity?: SessionObserver;
  complete(outcome: Outcome, allowIdentity?: boolean): void;
}
type SessionObserver = (
  request: IncomingMessage,
  eventTimeMs: number,
) => Promise<VerifiedSession> | undefined;
const pending = new Map<ServerResponse, RequestFacts>();
const pendingPublications = new Set<() => void>();
const noMatch = matchedRoute("");
export function noteGatewayIngress(
  c: Context,
  html: () => boolean,
  contract: ReturnType<typeof gatewayRouteContract>,
  observeIdentity?: SessionObserver,
) {
  const facts = pending.get(c.env?.outgoing);
  if (facts) {
    if (observeIdentity) facts.observeIdentity = observeIdentity;
    facts.intent = routeIntent(
      c.req.path,
      c.req.method,
      html(),
      new URL(c.req.url).pathname,
      contract,
    );
    facts.client = classifyClient(c.req.path, facts.intent.route_namespace, (name) =>
      c.req.header(name),
    );
  }
}
export function gatewayRequestId(c: Context) {
  return pending.get(c.env?.outgoing)?.requestId;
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

const sockets = new WeakMap<Socket, { responses: Set<ServerResponse>; close: () => void }>();

function observeSocket(socket: Socket, response: ServerResponse) {
  let tracker = sockets.get(socket);
  if (!tracker) {
    const responses = new Set<ServerResponse>();
    const close = () => {
      for (const item of responses)
        if (item.socket !== socket) pending.get(item)?.complete("aborted");
    };
    tracker = { responses, close };
    sockets.set(socket, tracker);
    socket.once("close", close);
  }
  const active = tracker;
  active.responses.add(response);
  return () => {
    active.responses.delete(response);
    if (!active.responses.size) {
      socket.removeListener("close", active.close);
      sockets.delete(socket);
    }
  };
}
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
  for (const [response, facts] of pending) facts.complete(closeOutcome(response), false);
  for (const flush of pendingPublications) flush();
}

export function observeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  release: string | undefined,
  metrics?: GatewayMetrics,
) {
  metrics?.admit();
  const started = performance.now();
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const requestId = randomUUID();
  const host = hostGroup(request.headers.host);
  const method = methods.has(request.method ?? "") ? request.method : "other";
  const target = request.url ?? "";
  const path = target.startsWith("/")
    ? (target.split("?", 1)[0] ?? "")
    : (URL.parse(target)?.pathname ?? "");
  const intent = routeIntent(path, request.method);
  const facts: RequestFacts = {
    requestId,
    intent,
    client: classifyClient(path, intent.route_namespace, (name) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : undefined;
    }),
    route: noMatch,
    upstreamStatus: null,
    upstreamFailed: false,
    complete,
  };
  pending.set(response, facts);
  const detachSocket = observeSocket(request.socket, response);
  let done = false;
  function complete(outcome: Outcome, allowIdentity = true) {
    if (done) return;
    done = true;
    pending.delete(response);
    detachSocket();
    const status = response.headersSent ? response.statusCode : null;
    const completedAt = Date.now();
    const event = {
      schema_version: 1,
      event: "http_request_completed",
      env: "test",
      service: "od-gateway",
      host_group: host,
      release: release ?? null,
      timestamp: new Date(completedAt).toISOString(),
      event_time_ms: completedAt,
      request_started_at: startedAt,
      ...facts.intent,
      ...facts.route,
      request_id: requestId,
      method,
      status,
      status_bucket: statusBucket(status),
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
      ...facts.client,
      bot_signal: "unavailable",
      cf_ray: null,
      alb_trace: null,
      trace_id: null,
    };
    let published = false;
    const flushUnknown = () => publish("unknown");
    function publish(state: "authenticated" | "unknown") {
      if (published) return;
      published = true;
      pendingPublications.delete(flushUnknown);
      const completed = {
        ...event,
        auth_state: state,
        auth_kind: state === "authenticated" ? "browser_session" : "unknown",
        identity_coverage: "not_collected",
      };
      console.log(JSON.stringify(completed));
      metrics?.complete(completed);
    }
    const identity =
      allowIdentity &&
      outcome === "completed" &&
      event.error_origin === "gateway" &&
      facts.upstreamStatus === null &&
      facts.client.client_type === "browser_likely" &&
      !facts.client.classification_conflict
        ? facts.observeIdentity?.(request, startedAtMs)
        : undefined;
    if (identity) {
      pendingPublications.add(flushUnknown);
      void identity.then((result) => publish(result.state), flushUnknown);
    } else publish("unknown");
  }
  response.once("finish", () => complete("completed"));
  response.once("close", () => complete(closeOutcome(response)));
  response.once("error", () => complete("stream_error"));
}
