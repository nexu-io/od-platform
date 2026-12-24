import { createCompletionLog } from "./completion-log.ts";
import { observationEnv } from "./env.ts";
import type { GameForwardObservation } from "./game-forward-observation.ts";
import { mountObservation, mountRoute } from "./mount-observation.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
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
import { proxyBackend, requestSurface, routeGroup } from "./http-dimensions.ts";
import { statusBucket } from "./request-status.ts";
import { classifyClient } from "./client-classifier.ts";
import type { GatewayMetrics } from "./gateway-metrics.ts";
import { trafficObservationRoute, type VerifiedSession } from "./session-observation.ts";
import { identityKeyVersion, type SyntheticGate } from "../../../registry/visitor-consent.ts";
import type { createTrafficDrillStore } from "./traffic-drill.ts";
import { isPrPreviewHost } from "../../../registry/pr-preview.ts";

type Outcome = "completed" | "aborted" | "stream_error";
interface RequestFacts {
  requestId: string;
  test: boolean;
  mount?: ReturnType<typeof mountObservation>;
  surface: string;
  backend: string;
  stream: boolean;
  intent: ReturnType<typeof routeIntent>;
  client: ReturnType<typeof classifyClient>;
  route: ReturnType<typeof matchedRoute>;
  upstreamStatus: number | null;
  upstreamFailed: boolean;
  siteIds?: ReturnType<typeof siteIds>;
  gameForward?: GameForwardObservation;
  drainTimeout?: boolean;
  observeIdentity?: SessionObserver;
  eventTimeMs: number;
  trafficEnabled: boolean;
  trafficGroup?: "document" | "api";
  trafficGate?: Promise<SyntheticGate>;
  complete(outcome: Outcome, allowIdentity?: boolean): void;
}
type SessionObserver = (
  request: IncomingMessage,
  eventTimeMs: number,
  gate?: SyntheticGate,
) => Promise<VerifiedSession> | undefined;
type CaptureTrafficGate = (
  request: Request,
  eventTimeMs: number,
  eligible: boolean,
) => Promise<SyntheticGate>;
type TrafficSink = Pick<ReturnType<typeof createTrafficDrillStore>, "record">;
export const completionLog = createCompletionLog(process.stdout);
const pending = new Map<ServerResponse, RequestFacts>();
const pendingPublications = new Set<() => void>();
const noMatch = matchedRoute("");
export function noteGatewayIngress(
  c: Context,
  html: () => boolean,
  contract: ReturnType<typeof gatewayRouteContract>,
  observeIdentity?: SessionObserver,
  captureTrafficGate?: CaptureTrafficGate,
  captureControl = false,
) {
  const facts = pending.get(c.env?.outgoing);
  if (!facts && !captureTrafficGate) return;
  const originalPath = new URL(c.req.url).pathname;
  if (facts) {
    if (observeIdentity) facts.observeIdentity = observeIdentity;
    facts.intent = routeIntent(c.req.path, c.req.method, html(), originalPath, contract);
    facts.surface = requestSurface(
      originalPath,
      facts.intent.route_namespace,
      facts.intent.product,
    );
    facts.client = classifyClient(c.req.path, facts.intent.route_namespace, (name) =>
      c.req.header(name),
    );
  }
  const group = c.req.method === "GET" ? trafficObservationRoute(originalPath) : undefined;
  if (captureTrafficGate && (captureControl || group)) {
    const gate = captureTrafficGate(c.req.raw, facts?.eventTimeMs ?? Date.now(), true).catch(
      () => ({ trustedSynthetic: false as const }),
    );
    if (facts?.trafficEnabled && group) {
      facts.trafficGroup = group;
      facts.trafficGate = gate;
    }
    return gate;
  }
}
export function gatewayRequestId(c: Context) {
  return pending.get(c.env?.outgoing)?.requestId;
}

export function observeMount(c: Context, service: string | undefined, local: string | undefined) {
  const facts = pending.get(c.env?.outgoing);
  if (!facts?.test) return;
  const route = mountRoute(service, local);
  if (!route) return;
  facts.route = matchedRoute("", route);
  facts.intent.expected_route_id = route;
  if (local || service?.startsWith("/auth/")) facts.intent.route_namespace = "auth";
  else if (service?.startsWith("/motion-api/")) facts.intent.route_namespace = "motion_api";
  facts.mount = mountObservation(c.req.raw.headers, facts.requestId);
  return facts.mount;
}

export function noteGatewayRoute(c: Context, override?: SpecialRoute, product?: string) {
  const facts = pending.get(c.env?.outgoing);
  if (!facts) return;
  if (!facts.mount || override) facts.route = matchedRoute(routePath(c), override);
  if (product) facts.intent.product = boundedProduct(product);
}

export function noteGatewayDrillFault(c: Context, documentRouteEnabled: boolean) {
  const facts = pending.get(c.env?.outgoing);
  if (!facts?.trafficGroup) return;
  if (facts.trafficGroup === "document") {
    if (documentRouteEnabled && facts.intent.expected_route_id === "shell.document")
      facts.route = matchedRoute("", "shell.document");
  } else if (facts.intent.route_namespace === "auth") facts.route = matchedRoute("/auth/*");
  else if (facts.intent.route_namespace === "motion_api")
    facts.route = matchedRoute("/motion-api/*");
}

export function noteProxyTarget(c: Context, product: string) {
  const facts = pending.get(c.env?.outgoing);
  if (facts) facts.backend = proxyBackend(product);
}

const eventStream = /^text\/event-stream(?:\s*;|$)/iu;

function siteIds(request?: IncomingMessage, egress?: boolean | null) {
  const ray = request?.headers["cf-ray"];
  const trace = request?.headers["x-amzn-trace-id"];
  const fields =
    typeof trace === "string" && trace.length <= 256 && !trace.includes(",")
      ? trace.split(";").map((field) => field.trim())
      : [];
  const ids = fields.filter((field) => /^(?:Self|Root)=1-[0-9a-f]{8}-[0-9a-f]{24}$/iu.test(field));
  const roots = ids.filter((field) => /^Root=/iu.test(field));
  return {
    cloudflare_egress: egress,
    cf_ray: typeof ray === "string" && /^[a-f0-9]{16,32}-[a-z]{3}$/iu.test(ray) ? ray : null,
    alb_trace: roots.length === 1 && ids.length <= 2 ? ids.join(";") : null,
  };
}

export function rejectionRequestId(response: ServerResponse) {
  return pending.get(response)?.requestId ?? randomUUID();
}

export function beginSiteRequest(
  request?: IncomingMessage,
  response?: ServerResponse,
  egress?: boolean | null,
) {
  const facts = response && pending.get(response);
  const detailed = !!facts || !!observationEnv;
  const ids = detailed ? siteIds(request, egress) : undefined;
  if (facts && ids) facts.siteIds = ids;
  const requestId = facts?.requestId ?? randomUUID();
  const started = performance.now();
  const startedAt = Date.now();
  return {
    requestId,
    started,
    detailed,
    record(
      status: number | null,
      reply?: IncomingMessage | null,
      observation?: GameForwardObservation,
      product?: "design" | "opentv",
    ) {
      if (facts || (!detailed && !observation)) return;
      const fields = observation?.fields(detailed);
      const line = JSON.stringify({
        event: "game_forward",
        backend: observation ? (product ?? GAME_PRODUCT) : "gateway",
        ...(detailed && { request_id: requestId, ...ids, edge_ids_verified: false, status }),
        ...(detailed &&
          request &&
          !reply &&
          status !== null &&
          status >= 400 && {
            route_namespace: routeIntent(request.url?.split("?", 1)[0] ?? "", request.method)
              .route_namespace,
          }),
        upstream_status: reply?.statusCode ?? null,
        duration_ms: performance.now() - started,
        request_started_at: new Date(startedAt).toISOString(),
        timestamp: new Date().toISOString(),
        ...fields,
      });
      if (!detailed) return console.log(line);
      completionLog.write(
        line,
        status === null || status >= 400 || !!observation?.retried || !!fields?.termination_reason,
      );
    },
  };
}

export function noteGameForward(
  response: ServerResponse,
  upstream: IncomingMessage | null,
  observation: GameForwardObservation,
  product?: "design" | "opentv",
) {
  const facts = pending.get(response);
  if (!facts) return;
  facts.gameForward = observation;
  facts.backend = product ?? GAME_PRODUCT;
  facts.surface = product ?? GAME_PRODUCT;
  facts.intent.product = product ?? GAME_PRODUCT;
  if (product) {
    facts.intent.route_namespace = "product_api";
    facts.route = matchedRoute("/api/:product/*");
  }
  facts.stream = eventStream.test(upstream?.headers["content-type"] ?? "");
  facts.upstreamStatus = upstream?.statusCode ?? null;
  facts.upstreamFailed = !upstream;
}

export function noteUpstreamResponse(c: Context, upstream: Response | null) {
  const facts = pending.get(c.env?.outgoing);
  if (facts) {
    facts.stream = eventStream.test(upstream?.headers.get("content-type") ?? "");
    facts.upstreamStatus = upstream?.status ?? null;
    facts.upstreamFailed = upstream === null;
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

export function finishPendingRequests(reason?: "drain_timeout") {
  for (const [response, facts] of pending) {
    const outcome = closeOutcome(response);
    if (reason && outcome === "aborted" && !response.destroyed && !response.req.socket.destroyed)
      facts.drainTimeout = true;
    facts.complete(outcome, false);
  }
  for (const flush of pendingPublications) flush();
}

export function observeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  mode: { env: "test"; drill?: TrafficSink | undefined } | { env: "prod" },
  release: string | undefined,
  metrics?: GatewayMetrics,
) {
  const drill = mode.env === "test" ? mode.drill : undefined;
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
    test: mode.env === "test",
    surface: requestSurface(path, intent.route_namespace, intent.product),
    backend: "gateway",
    stream: false,
    eventTimeMs: startedAtMs,
    trafficEnabled: !!drill,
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
    if (outcome !== "completed")
      facts.gameForward?.fail(facts.drainTimeout ? "drain_timeout" : "downstream_closed");
    const event = {
      schema_version: 1,
      event: "http_request_completed",
      env: mode.env,
      surface: facts.surface,
      backend: facts.backend,
      route_group: routeGroup(facts.route.route_id, facts.intent, facts.stream, path),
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
      ...(facts.drainTimeout && { termination_reason: "drain_timeout" }),
      ...facts.gameForward?.fields(),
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
      ...(status !== null &&
        status >= 400 &&
        facts.upstreamStatus === null && {
          cloudflare_egress: facts.siteIds?.cloudflare_egress,
        }),
      cf_ray: facts.siteIds?.cf_ray ?? null,
      ...facts.mount?.fields(),
      alb_trace: facts.siteIds?.alb_trace ?? null,
      ...(facts.siteIds && { edge_ids_verified: false }),
      trace_id: null,
    };
    const writeStarted = performance.now();
    let published = false;
    const unknown: VerifiedSession = { state: "unknown" };
    const flushUnknown = () => publish(unknown);
    function publish(result: VerifiedSession, gate?: SyntheticGate) {
      if (published) return;
      published = true;
      pendingPublications.delete(flushUnknown);
      const completed = {
        ...event,
        auth_state: result.state,
        auth_kind: result.state === "authenticated" ? "browser_session" : "unknown",
        identity_coverage: "not_collected",
      };
      completionLog.write(
        JSON.stringify(completed),
        status === null || status >= 400 || outcome !== "completed" || !!facts.gameForward?.retried,
      );
      metrics?.complete(completed);
      if (!drill || !gate?.trustedSynthetic || !facts.trafficGroup || host !== "apps") return;
      const g = gate.grant;
      const keyVersion = identityKeyVersion(startedAtMs);
      const account =
        result.state === "authenticated" &&
        result.keyVersion === keyVersion &&
        result.checkedAtMs >= startedAtMs &&
        result.checkedAtMs <= Date.now() &&
        result.expiresAtMs > Date.now() &&
        g?.accountLinkAllowed;
      void drill
        .record({
          completion: {
            env: "test",
            service: "od-gateway",
            eventKind: "completion",
            requestId,
            eventTimeMs: startedAtMs,
            hostGroup: "apps",
            routeGroup: facts.trafficGroup,
            routeNamespace: event.route_namespace,
            routeId: event.route_id,
            expectedRouteId: event.expected_route_id,
            routeMatched: event.route_matched,
            status,
            outcome,
            errorOrigin: event.error_origin,
            clientType: facts.client.classification_conflict ? "unknown" : event.client_type,
            authState: account ? "authenticated" : "unknown",
            authKind: account ? "browser_session" : "unknown",
            keyVersion,
          },
          gate,
          identity:
            g && !facts.client.classification_conflict && event.client_type === "browser_likely"
              ? {
                  visitorHash: g.visitorHash,
                  accountHash: account ? result.accountHash : null,
                  sessionHash: account ? result.sessionHash : null,
                  keyVersion,
                  accountGeneration: account ? result.accountGeneration : null,
                }
              : null,
        })
        .then(
          (written) => metrics?.trafficDrill(written, performance.now() - writeStarted),
          () => metrics?.trafficDrill("unavailable", performance.now() - writeStarted),
        );
    }
    const eligibleIdentity =
      mode.env === "test" &&
      allowIdentity &&
      outcome === "completed" &&
      event.error_origin === "gateway" &&
      facts.upstreamStatus === null &&
      facts.client.client_type === "browser_likely" &&
      !facts.client.classification_conflict;
    if (drill && facts.trafficGate) {
      pendingPublications.add(flushUnknown);
      void facts.trafficGate
        .then(async (gate) => {
          let result: VerifiedSession | undefined;
          try {
            if (eligibleIdentity && gate.trustedSynthetic)
              result = await facts.observeIdentity?.(request, startedAtMs, gate);
          } catch {
            result = unknown;
          }
          publish(result ?? unknown, gate);
        })
        .catch(flushUnknown);
      return;
    }
    const identity = eligibleIdentity ? facts.observeIdentity?.(request, startedAtMs) : undefined;
    if (identity) {
      pendingPublications.add(flushUnknown);
      void identity.then((result) => publish(result), flushUnknown);
    } else publish(unknown);
  }
  response.once("finish", () => complete("completed"));
  response.once("close", () => complete(closeOutcome(response)));
  response.once("error", () => complete("stream_error"));
}
