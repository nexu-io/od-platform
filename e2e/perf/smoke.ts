import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tempDirectory } from "../../scripts/lib/temp-directory.ts";
import type { measurePage } from "./browser.ts";
import type { measureGateway } from "./gateway.ts";

type Sample = Awaited<ReturnType<typeof measurePage>> & { round: number; position: number };
type Target = {
  samples: Sample[];
  summary: { key: string; median: number | null; count: number }[];
  gateway: Awaited<ReturnType<typeof measureGateway>> | null;
};

async function serveFixture() {
  const visits: string[] = [];
  const server = createServer((request, response) => {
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
  process.on("message", () => process.send?.(visits));
  process.send?.(`http://127.0.0.1:${address.port}`);
}

async function capture(outputDir: string) {
  const fixture = fork(import.meta.filename, ["--fixture"], {
    cwd: outputDir,
    execArgv: ["--import", fileURLToPath(new URL("./gateway-probe.ts", import.meta.url))],
    env: { OD_PERF_GATEWAY_SOCKET: "8080" },
  });
  const exited = once(fixture, "exit");
  const receive = () =>
    Promise.race([
      once(fixture, "message", { signal: AbortSignal.timeout(5_000) }).then(([message]) => message),
      exited.then(([code, signal]) => {
        throw new Error(`Fixture exited before replying (${code ?? signal})`);
      }),
    ]);
  try {
    const origin = await receive();
    assert.equal(typeof origin, "string");
    const cli = fileURLToPath(new URL("./compare.ts", import.meta.url));
    const run = promisify(execFile);
    await assert.rejects(
      run(
        process.execPath,
        [cli, "--target", `Visible=${origin}/a?key=value`, "--gateway", "Visible=missing.sock"],
        {
          cwd: outputDir,
          timeout: 10_000,
        },
      ),
      /Gateway probe unavailable for "Visible"[\s\S]*ENOENT/,
    );
    await run(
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
        "--gateway",
        "Visible=8080",
        "--out",
        outputDir,
      ],
      { cwd: outputDir, timeout: 60_000 },
    );
    const fixtureVisits = receive();
    fixture.send("visits");
    const visits = await fixtureVisits;
    assert.deepEqual(visits, [
      "/a?key=value",
      "/b",
      "/b",
      "/a?key=value",
      ...Array<string>(72).fill("/a?key=value"),
    ]);
    return fixture.pid;
  } finally {
    fixture.kill();
    await exited;
  }
}

async function smoke() {
  using output = tempDirectory("od-perf-smoke-");
  const fixturePid = await capture(output.path);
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
  assert.equal(visible.summary.find(({ key }) => key === "ttfbMs")?.median, median);
  assert.ok(hidden.samples.every(({ ttiProxyMs }) => ttiProxyMs === null));
  assert.equal(hidden.summary.find(({ key }) => key === "ttiProxyMs")?.count, 0);
  assert.equal(visible.gateway?.pid, fixturePid);
  assert.equal(visible.gateway?.requests, 64);
  assert.ok(visible.gateway.cpuMsPerDocument > 0 && visible.gateway.peakRssBytes > 0);
  assert.equal(hidden.gateway, null);
  const markdown = await readFile(join(output.path, "comparison.md"), "utf8");
  assert.match(markdown, /\| Visible \|/);
  assert.match(markdown, /\| Hidden &#124; main \|.*\| — \|/);
  assert.ok(markdown.includes("| Gateway CPU (ms/doc) | Gateway sampled peak RSS (MiB) |"));
  console.log("Performance comparison smoke test passed");
}

if (process.argv[2] === "--fixture") {
  await serveFixture();
} else {
  await smoke();
}
