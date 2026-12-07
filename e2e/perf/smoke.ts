import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tempDirectory } from "../../scripts/lib/temp-directory.ts";
import type { measurePage } from "./browser.ts";

type Sample = Awaited<ReturnType<typeof measurePage>> & { round: number; position: number };
type Target = {
  samples: Sample[];
  summary: { key: string; median: number | null; count: number }[];
};

using output = tempDirectory("od-perf-smoke-");
const visits: string[] = [];
await using server = createServer((request, response) => {
  const path = request.url;
  if (path !== "/a?key=value" && path !== "/b") {
    response.writeHead(404).end();
    return;
  }
  visits.push(path);
  response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html>
    <html lang="en"><meta charset="utf-8"><title>Performance fixture</title>
    <body><main${path === "/b" ? " hidden" : ""}>Performance fixture</main><p>Page content</p>
    <script>
      const end = performance.now() + 100;
      while (performance.now() < end) {}
    </script></body></html>`);
}).listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const cli = fileURLToPath(new URL("./compare.ts", import.meta.url));
await promisify(execFile)(
  process.execPath,
  [
    cli,
    "--target",
    `Visible=${origin}/a?key=value`,
    "--target",
    `Hidden | main=${origin}/b`,
    "--rounds",
    "2",
    "--observe-ms",
    "2000",
    "--ready-selector",
    "main",
    "--out",
    output.path,
  ],
  { timeout: 60_000 },
);

assert.deepEqual(visits, ["/a?key=value", "/b", "/b", "/a?key=value"]);
const report = JSON.parse(await readFile(join(output.path, "comparison.json"), "utf8")) as {
  targets: Target[];
};
const [visible, hidden] = report.targets;
assert.ok(visible && hidden);
assert.deepEqual(
  visible.samples.map(({ round, position }) => [round, position]),
  [
    [1, 1],
    [2, 2],
  ],
);
for (const {
  ttfbMs,
  fcpMs,
  lcpMs,
  cls,
  ttiProxyMs,
  readyMs,
  lastLongTaskEndMs,
} of visible.samples) {
  assert.ok(ttfbMs > 0 && fcpMs !== null && fcpMs >= ttfbMs && lcpMs !== null && lcpMs >= fcpMs);
  assert.equal(cls, 0);
  assert.ok(readyMs !== null && lastLongTaskEndMs > 100);
  assert.equal(ttiProxyMs, Math.max(readyMs, lastLongTaskEndMs) + 500);
}
const median = visible.samples.reduce((sum, sample) => sum + sample.ttfbMs, 0) / 2;
assert.deepEqual(visible.summary.find(({ key }) => key === "ttfbMs")?.median, median);
assert.ok(hidden.samples.every(({ ttiProxyMs }) => ttiProxyMs === null));
assert.deepEqual(hidden.summary.find(({ key }) => key === "ttiProxyMs")?.count, 0);
const markdown = await readFile(join(output.path, "comparison.md"), "utf8");
assert.match(markdown, /\| Visible \|/);
assert.match(markdown, /\| Hidden &#124; main \|.*\| — \|/);
console.log("Performance comparison smoke test passed");
