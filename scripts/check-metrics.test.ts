import { expect, it } from "vitest";
import { metricEmissions } from "./lib/metric-emissions.ts";

it("finds supported metric sinks and checks explicit label keys", () => {
  const source = [
    'metrics.count("good", 1, { attributes: { snapshot: id, app: name } });',
    "sdk.metrics.distribution(`od.shell.navigation.${phase}`, duration, { attributes });",
    'console.log(JSON.stringify({ metric: "archive", app: name }));',
    "metrics.gauge(dynamic, 1);",
  ].join("\n");
  expect(metricEmissions("test.ts", source)).toEqual([
    { name: "good", labels: ["snapshot", "app"], line: 1 },
    { name: "od.shell.navigation.${phase}", labels: [], line: 2 },
    { name: "archive", labels: ["app"], line: 3 },
    { name: "<unresolved metric>", labels: [], line: 4 },
  ]);
});
