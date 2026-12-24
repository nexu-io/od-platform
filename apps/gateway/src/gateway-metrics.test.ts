import { once } from "node:events";
import { get, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { GatewayMetrics, listenMetrics } from "./gateway-metrics.ts";

const base = {
  surface: "motion",
  backend: "motion",
  route_group: "api",
  product: "motion",
  route_id: "proxy.api",
  route_namespace: "motion_api",
  method: "GET",
  status: 200,
  client_type: "cli",
  client_evidence: "heuristic",
  outcome: "completed",
  duration_ms: 10,
};
const samples = (metrics: GatewayMetrics, name: string) =>
  metrics
    .render()
    .split("\n")
    .filter((line) => line.startsWith(name + "{"));
const sampleValue = (line: string) => Number(line.split(" ").at(-1));

it("counts each completion in both bounded views and records duration/early-close once", () => {
  const metrics = new GatewayMetrics();
  metrics.admit();
  metrics.admit();
  metrics.complete(base);
  metrics.complete({ ...base, status: null, outcome: "aborted", duration_ms: 30 });
  for (const name of [
    "od_http_requests_total",
    "od_http_classified_requests_total",
    "od_http_request_duration_seconds_count",
    "od_ops_http_duration_seconds_count",
    "od_ops_http_requests_total",
  ])
    expect(
      samples(metrics, name)
        .map(sampleValue)
        .reduce((a, b) => a + b, 0),
    ).toBe(2);
  expect(metrics.render()).toContain('od_http_admitted_total{service="od-gateway"} 2');
  expect(metrics.render()).toContain('outcome="aborted"} 1');
  const labels =
    'surface="motion",backend="motion",route_group="api",outcome="aborted",status_class="none"';
  expect(samples(metrics, "od_ops_http_requests_total")).toContain(
    `od_ops_http_requests_total{${labels}} 1`,
  );
  expect(samples(metrics, "od_ops_http_duration_seconds_sum")).toContain(
    `od_ops_http_duration_seconds_sum{${labels}} 0.03`,
  );
  const buckets = samples(metrics, "od_http_request_duration_seconds_bucket").filter((line) =>
    line.includes('status_class="2xx"'),
  );
  expect(buckets.map(sampleValue)).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

it("does not create series from raw request attributes or forbidden client/group combinations", () => {
  const metrics = new GatewayMetrics();
  for (let i = 0; i < 10000; i++) {
    const raw = `FAKE_PRIVATE_${i}`;
    const attributes = {
      route_namespace: raw,
      route_id: raw,
      product: raw,
      method: raw,
      surface: raw,
      backend: raw,
      route_group: raw,
      outcome: raw,
    };
    metrics.complete({
      ...base,
      ...attributes,
      client_type: raw,
      client_evidence: raw,
      duration_ms: i,
    });
  }
  metrics.complete({ ...base, route_namespace: "shell", client_type: "cli" });
  expect(metrics.render()).not.toContain("FAKE_PRIVATE");
  expect(metrics.render()).not.toContain('client_type="cli"');
  expect(samples(metrics, "od_ops_http_requests_total")).toHaveLength(2);
  expect(samples(metrics, "od_ops_http_duration_seconds_count")).toHaveLength(2);
  expect(samples(metrics, "od_http_request_duration_seconds_count")).toHaveLength(2);
  expect(
    metrics
      .render()
      .split("\n")
      .filter((line) => !line.includes("od_ops_")).length,
  ).toBeLessThan(50);
});

it.each([
  ["gateway.game_fixture", "shell"],
  ["proxy.game_auth", "auth"],
])("keeps the Game product bounded in both metrics for %s", (route_id, route_namespace) => {
  const metrics = new GatewayMetrics();
  metrics.complete({
    ...base,
    product: "game",
    route_id,
    route_namespace,
    client_type: "browser_likely",
  });
  for (const name of ["od_http_requests_total", "od_http_classified_requests_total"]) {
    const lines = samples(metrics, name);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('product="game"');
    expect(sampleValue(lines[0]!)).toBe(1);
  }
});

it.each([undefined, "127.0.0.2"])(
  "serves the production scraper on %s without admitting scrape traffic",
  async (podIp) => {
    const metrics = new GatewayMetrics();
    const server = listenMetrics(metrics, 0, "prod", podIp);
    metrics.complete(base);
    try {
      await once(server, "listening");
      expect((server.address() as AddressInfo).address).toBe(podIp ?? "127.0.0.1");
      const url = `http://${podIp ?? "127.0.0.1"}:${(server.address() as AddressInfo).port}`;
      const request = (path: string) =>
        new Promise<IncomingMessage>((resolve, reject) =>
          get(url + path, resolve).once("error", reject),
        );
      const response = await request("/metrics");
      expect(response.headers["content-type"]).toContain("text/plain");
      const body = await text(response);
      expect(body).toContain("od_ops_http_requests_total{");
      expect(body).toContain("od_ops_http_duration_seconds_bucket{");
      expect(
        body
          .trim()
          .split("\n")
          .every((line) => /^(?:# TYPE )?od_ops_http_/u.test(line)),
      ).toBe(Boolean(podIp));
      expect(body.includes('od_http_admitted_total{service="od-gateway"} 0')).toBe(!podIp);
      const missing = await request("/healthz");
      expect(missing.statusCode).toBe(404);
      missing.resume();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("accepts only two bounded authentication states and never identifies program calls", () => {
  const metrics = new GatewayMetrics();
  const browser = { ...base, client_type: "browser_likely" };
  metrics.complete({ ...browser, auth_state: "authenticated" });
  metrics.complete({ ...browser, auth_state: "FAKE_PRIVATE" });
  metrics.complete({ ...base, auth_state: "authenticated" });
  const lines = samples(metrics, "od_http_classified_requests_total");
  expect(lines.filter((line) => line.includes('auth_state="authenticated"'))).toHaveLength(1);
  expect(lines.find((line) => line.includes('client_type="cli"'))).toContain(
    'auth_state="unknown"',
  );
  expect(lines.join("")).not.toContain("FAKE_PRIVATE");
});

it("counts the bounded consent POST method without a visitor or grant label", () => {
  const metrics = new GatewayMetrics();
  metrics.complete({
    ...base,
    product: "none",
    route_namespace: "shell",
    route_id: "gateway.visitor_consent",
    method: "POST",
    client_type: "browser_likely",
  });
  expect(samples(metrics, "od_http_requests_total")).toEqual([
    'od_http_requests_total{service="od-gateway",product="none",route_id="gateway.visitor_consent",method="POST",status_bucket="2xx"} 1',
  ]);
});

it("emits bounded synthetic pipeline results and timing only after authorized writes", () => {
  const metrics = new GatewayMetrics();
  expect(metrics.render()).not.toContain("od_traffic_drill");
  metrics.trafficDrill("accepted", 25);
  metrics.trafficDrill("unknown", 40);
  metrics.trafficDrill("unavailable", 300);
  metrics.trafficDrill("duplicate", 5);
  expect(samples(metrics, "od_traffic_drill_records_total")).toHaveLength(4);
  expect(
    samples(metrics, "od_traffic_drill_write_duration_seconds_count").map(sampleValue),
  ).toEqual([2]);
  expect(samples(metrics, "od_traffic_drill_last_write_timestamp_seconds")).toHaveLength(1);
});

it("renders separate bounded flag admission and in-memory evaluation histograms", () => {
  const metrics = new GatewayMetrics();
  metrics.featureTiming("admission", 35);
  metrics.featureTiming("evaluation", 0.5);
  expect(samples(metrics, "od_feature_duration_seconds_count")).toEqual([
    'od_feature_duration_seconds_count{service="od-gateway",phase="admission"} 1',
    'od_feature_duration_seconds_count{service="od-gateway",phase="evaluation"} 1',
  ]);
});
