import { completionLog } from "./request-observation.ts";
import { createServer } from "node:http";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { statusBucket } from "./request-status.ts";
import { boundedRouteId } from "./request-routes.ts";
import type { TrafficDrillResult } from "./traffic-drill.ts";

interface MetricEvent {
  surface: string;
  backend: string;
  route_group: string;
  product: string;
  route_id: string;
  route_namespace: string;
  method: string | undefined;
  status: number | null;
  client_type: string;
  client_evidence: string;
  auth_state?: string;
  outcome: string;
  duration_ms: number;
}

const commonClients = ["browser_likely", "known_bot", "unknown"];
const apiClients = [...commonClients, "cli", "skill", "api_other"];
const groups = new Map([
  ["motion_web", { clients: commonClients, products: ["motion"] }],
  ["product_web", { clients: commonClients, products: ["game"] }],
  ["motion_api", { clients: apiClients, products: ["motion"] }],
  ["product_api", { clients: apiClients, products: ["game"] }],
  ["mcp", { clients: [...commonClients, "mcp"], products: ["motion"] }],
  ["oauth", { clients: apiClients, products: ["motion"] }],
  ["auth", { clients: apiClients, products: ["motion", GAME_PRODUCT] }],
  ["shell", { clients: [...commonClients, "monitor"], products: ["none", GAME_PRODUCT] }],
  ["assets", { clients: commonClients, products: ["motion", "none"] }],
  ["preview", { clients: commonClients, products: ["none"] }],
  ["other_unmatched", { clients: commonClients, products: ["none"] }],
]);
const productLabels = new Set(["motion", "game", "other", "none"]);
const evidenceLabels = new Set(["heuristic", "declared", "unknown"]);
const multiProductRoutes = new Set([
  "proxy.api",
  "shell.document",
  "shell.asset",
  "unmatched",
  "gateway.draining",
]);
const gameProductRoutes = new Set([
  "gateway.game_fixture",
  "proxy.game_auth",
  "proxy.game_catalogue",
]);
function routeProduct(route: string, product: string) {
  if (gameProductRoutes.has(route)) return product === GAME_PRODUCT ? product : "other";
  if (multiProductRoutes.has(route)) return product;
  if (route.startsWith("proxy.") || route.startsWith("mount.") || route === "motion.release_asset")
    return product === MOTION_PRODUCT ? product : "other";
  return product === "none" ? product : "other";
}
const histogramRoutes = new Set([
  "shell.document",
  "shell.asset",
  "proxy.api",
  "proxy.mcp",
  "unmatched",
]);
const buckets = [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 5, 30];

const serviceLabel = 'service="od-gateway"';
class Counters {
  private values = new Map<string, number>();
  add(key: string) {
    this.values.set(key, (this.values.get(key) ?? 0) + 1);
  }
  render(name: string) {
    return [...this.values].map(([key, value]) => `${name}{${key}} ${value}`);
  }
}

interface HistogramValue {
  count: number;
  sum: number;
  hits: number[];
}
function observeHistogram(value: HistogramValue, durationMs: number) {
  const seconds = Math.max(0, durationMs / 1000);
  value.count += 1;
  value.sum += seconds;
  for (const [index, boundary] of buckets.entries())
    if (seconds <= boundary) value.hits[index] = (value.hits[index] ?? 0) + 1;
}
function renderHistogram(name: string, key: string, value: HistogramValue) {
  return [
    ...buckets.map(
      (boundary, index) => `${name}_bucket{${key},le="${boundary}"} ${value.hits[index]}`,
    ),
    `${name}_bucket{${key},le="+Inf"} ${value.count}`,
    `${name}_sum{${key}} ${value.sum}`,
    `${name}_count{${key}} ${value.count}`,
  ];
}
const surfaces = new Set(["game", "motion", "design", "shell"]);
const backends = new Set(["game", "motion", "design", "amr", "gateway"]);
const routeGroups = new Set(["document", "api", "stream", "mcp", "auth", "preview", "asset"]);

function opsKey(event: MetricEvent, statusClass: string) {
  const surface = surfaces.has(event.surface) ? event.surface : "other";
  const backend = backends.has(event.backend) ? event.backend : "other";
  const group = routeGroups.has(event.route_group) ? event.route_group : "other";
  const outcome =
    event.outcome === "completed" || event.outcome === "stream_error" ? event.outcome : "aborted";
  return `surface="${surface}",backend="${backend}",route_group="${group}",outcome="${outcome}",status_class="${statusClass === "other" ? "none" : statusClass}"`;
}

function recordDuration(values: Map<string, HistogramValue>, key: string, durationMs: number) {
  let value = values.get(key);
  if (!value) {
    value = { count: 0, sum: 0, hits: buckets.map(() => 0) };
    values.set(key, value);
  }
  observeHistogram(value, durationMs);
}

export class GatewayMetrics {
  private admitted = 0;
  private byRoute = new Counters();
  private classified = new Counters();
  private evidence = new Counters();
  private earlyClose = new Counters();
  private operations = new Map<string, HistogramValue>();
  private duration = new Map<string, HistogramValue>();
  private flagDuration = new Map<"admission" | "evaluation", HistogramValue>();
  private slowDocuments = new Counters();
  private retryDelay: HistogramValue = { count: 0, sum: 0, hits: buckets.map(() => 0) };
  private drill = new Counters();
  private drillDuration: HistogramValue = { count: 0, sum: 0, hits: buckets.map(() => 0) };
  private drillLastWrite = 0;

  slowGameDocument(reused: boolean) {
    this.slowDocuments.add(`${serviceLabel},upstream_socket="${reused ? "reused" : "new"}"`);
  }

  gameDocumentRetry(durationMs: number) {
    observeHistogram(this.retryDelay, durationMs);
  }

  featureTiming(phase: "admission" | "evaluation", durationMs: number) {
    let value = this.flagDuration.get(phase);
    if (!value) {
      value = { count: 0, sum: 0, hits: buckets.map(() => 0) };
      this.flagDuration.set(phase, value);
    }
    observeHistogram(value, durationMs);
  }

  trafficDrill(result: TrafficDrillResult, durationMs: number) {
    this.drill.add(`${serviceLabel},result="${result}"`);
    if (result !== "accepted" && result !== "unknown") return;
    this.drillLastWrite = Date.now() / 1000;
    observeHistogram(this.drillDuration, durationMs);
  }

  admit() {
    this.admitted += 1;
  }

  complete(event: MetricEvent) {
    const group = groups.has(event.route_namespace) ? event.route_namespace : "other_unmatched";
    const allowed = groups.get(group) ?? { clients: commonClients, products: ["none"] };
    const client = allowed.clients.includes(event.client_type) ? event.client_type : "unknown";
    const groupProduct = allowed.products.includes(event.product) ? event.product : "other";
    const route = boundedRouteId(event.route_id);
    const readable =
      (route.startsWith("gateway.") &&
        route !== "gateway.draining" &&
        route !== "gateway.visitor_consent" &&
        route !== "gateway.statistics_consent" &&
        route !== "gateway.feature_bulk") ||
      route.startsWith("shell.") ||
      route === "motion.release_asset" ||
      route === "preview.frontend";
    const method =
      event.method === "GET" || (!readable && event.method === "POST") ? event.method : "other";
    const status = statusBucket(event.status);
    const product = productLabels.has(event.product) ? event.product : "other";
    this.byRoute.add(
      `${serviceLabel},product="${routeProduct(route, product)}",route_id="${route}",method="${method}",status_bucket="${status}"`,
    );
    const auth =
      client === "browser_likely" && event.auth_state === "authenticated"
        ? "authenticated"
        : "unknown";
    this.classified.add(
      `${serviceLabel},product="${groupProduct}",route_group="${group}",status_bucket="${status}",client_type="${client}",auth_state="${auth}"`,
    );
    const evidence =
      client === event.client_type && evidenceLabels.has(event.client_evidence)
        ? event.client_evidence
        : "unknown";
    this.evidence.add(`${serviceLabel},client_type="${client}",evidence="${evidence}"`);
    if (event.outcome === "aborted" || event.outcome === "stream_error")
      this.earlyClose.add(`${serviceLabel},outcome="${event.outcome}"`);
    const statusClass =
      event.status !== null && event.status >= 100 && event.status < 600
        ? `${Math.trunc(event.status / 100)}xx`
        : "other";
    const histogramRoute = histogramRoutes.has(route) ? route : "other";
    const histogramKey = `${serviceLabel},route_id="${histogramRoute}",method="${method === "GET" ? "GET" : "other"}",status_class="${statusClass}"`;
    recordDuration(this.duration, histogramKey, event.duration_ms);
    recordDuration(this.operations, opsKey(event, statusClass), event.duration_ms);
  }

  operationRows() {
    const rows: string[] = [];
    rows.push("# TYPE od_ops_http_requests_total counter");
    for (const [key, value] of this.operations)
      rows.push(`od_ops_http_requests_total{${key}} ${value.count}`);
    const opsDuration = "od_ops_http_duration_seconds";
    rows.push(`# TYPE ${opsDuration} histogram`);
    for (const [key, value] of this.operations)
      rows.push(...renderHistogram(opsDuration, key, value));
    return rows;
  }

  render() {
    const name = "od_http_request_duration_seconds";
    const log = completionLog.stats();
    const rows = [
      "# TYPE od_http_completion_log_queue_bytes gauge",
      `od_http_completion_log_queue_bytes{${serviceLabel}} ${log.queuedBytes}`,
      "# TYPE od_http_completion_log_dropped_total counter",
      `od_http_completion_log_dropped_total{${serviceLabel},priority="regular"} ${log.regular}`,
      `od_http_completion_log_dropped_total{${serviceLabel},priority="priority"} ${log.priority}`,
      "# TYPE od_http_admitted_total counter",
      `od_http_admitted_total{${serviceLabel}} ${this.admitted}`,
      "# TYPE od_http_requests_total counter",
      ...this.byRoute.render("od_http_requests_total"),
      "# TYPE od_http_classified_requests_total counter",
      ...this.classified.render("od_http_classified_requests_total"),
      "# TYPE od_classification_total counter",
      ...this.evidence.render("od_classification_total"),
      "# TYPE od_http_aborted_total counter",
      ...this.earlyClose.render("od_http_aborted_total"),
      `# TYPE ${name} histogram`,
    ];
    for (const [key, value] of this.duration) rows.push(...renderHistogram(name, key, value));
    rows.push(...this.operationRows());
    if (this.flagDuration.size) {
      const flagName = "od_feature_duration_seconds";
      rows.push(`# TYPE ${flagName} histogram`);
      for (const [phase, value] of this.flagDuration)
        rows.push(...renderHistogram(flagName, `${serviceLabel},phase="${phase}"`, value));
    }
    const slowName = "od_game_document_slow_headers_total";
    const slow = this.slowDocuments.render(slowName);
    if (slow.length) rows.push(`# TYPE ${slowName} counter`, ...slow);
    if (this.retryDelay.count) {
      const retryName = "od_game_document_retry_delay_seconds";
      rows.push(
        `# TYPE ${retryName} histogram`,
        ...renderHistogram(retryName, serviceLabel, this.retryDelay),
      );
    }
    const drill = this.drill.render("od_traffic_drill_records_total");
    if (drill.length) rows.push("# TYPE od_traffic_drill_records_total counter", ...drill);
    if (this.drillDuration.count) {
      const drillName = "od_traffic_drill_write_duration_seconds";
      rows.push(
        `# TYPE ${drillName} histogram`,
        ...renderHistogram(drillName, serviceLabel, this.drillDuration),
        "# TYPE od_traffic_drill_last_write_timestamp_seconds gauge",
        `od_traffic_drill_last_write_timestamp_seconds{${serviceLabel}} ${this.drillLastWrite}`,
      );
    }
    return rows.join("\n") + "\n";
  }
}

export function listenMetrics(
  metrics: GatewayMetrics,
  port: number,
  env: "prod" | "test",
  podIp?: string,
) {
  const opsHost = env === "prod" ? podIp : undefined;
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/metrics") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(opsHost ? metrics.operationRows().join("\n") + "\n" : metrics.render());
  });
  server.on("error", () => console.warn("od-platform gateway: metrics listener unavailable"));
  if (env === "test") server.listen(port);
  else server.listen(port, opsHost ?? "127.0.0.1");
  return server;
}
