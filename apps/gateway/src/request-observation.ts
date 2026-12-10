import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Context } from "hono";
import { routeIntent, gatewayRouteContract } from "./request-routes.ts";
import { isPrPreviewHost } from "../../../registry/pr-preview.ts";

type Outcome = "completed" | "aborted" | "stream_error";
interface RequestFacts {
  intent: ReturnType<typeof routeIntent>;
  complete(outcome: Outcome): void;
}
const pending = new Map<ServerResponse, RequestFacts>();
export function noteGatewayIngress(
  c: Context,
  html: () => boolean,
  contract: ReturnType<typeof gatewayRouteContract>,
) {
  const facts = pending.get(c.env?.outgoing);
  if (facts)
    facts.intent = routeIntent(
      c.req.path,
      c.req.method,
      html(),
      new URL(c.req.url).pathname,
      contract,
    );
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
  const host = hostGroup(request.headers.host);
  const method = methods.has(request.method ?? "") ? request.method : "other";
  const target = request.url ?? "";
  const path = target.startsWith("/")
    ? (target.split("?", 1)[0] ?? "")
    : (URL.parse(target)?.pathname ?? "");
  const facts: RequestFacts = { intent: routeIntent(path, request.method), complete };
  pending.set(response, facts);
  const detachSocket = observeSocket(request.socket, response);
  let done = false;
  function complete(outcome: Outcome) {
    if (done) return;
    done = true;
    pending.delete(response);
    detachSocket();
    console.log(
      JSON.stringify({
        schema_version: 1,
        event: "http_request_lifecycle",
        env: "test",
        service: "od-gateway",
        host_group: host,
        release: release ?? null,
        timestamp: new Date().toISOString(),
        request_started_at: startedAt,
        ...facts.intent,
        request_id: requestId,
        method,
        status: response.headersSent ? response.statusCode : null,
        outcome,
        duration_ms: performance.now() - started,
        identity_coverage: "not_collected",
      }),
    );
  }
  response.once("finish", () => complete("completed"));
  response.once("close", () => complete(closeOutcome(response)));
  response.once("error", () => complete("stream_error"));
}
