import { mkdir, writeFile } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { measurePage, profile } from "./browser.ts";
import { gatewayProfile, measureGateway, readGatewayProbe } from "./gateway.ts";

const usage = `Usage: node e2e/perf/compare.ts --target NAME=URL [--target NAME=URL ...]
  --rounds N             Visits per target (default 3)
  --observe-ms N         Milliseconds from navigation start (default 20000)
  --ready-selector CSS   Visible element for the TTI proxy (default body)
  --gateway NAME=SOCKET  Sample a local Node gateway after the browser runs
  --out DIR              Report directory (default playwright-report/perf)
  --help                 Show this help
`;

function assignments(items: string[], option: string) {
  const entries = new Map<string, string>();
  for (const item of items) {
    const split = item.indexOf("=");
    const name = item.slice(0, split).trim();
    const value = item.slice(split + 1);
    if (split < 1 || !name || /[\r\n]/.test(name) || !value) {
      throw new Error(`${option} requires NAME=VALUE`);
    }
    if (entries.has(name)) throw new Error(`Duplicate name for ${option}: ${name}`);
    entries.set(name, value);
  }
  return entries;
}

function positiveInteger(value: string, option: string) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${option} requires a positive integer`);
  }
  return number;
}

function targetUrl(name: string, value: string) {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Target "${name}" requires an HTTP(S) URL without embedded credentials`);
  }
  return url.href;
}

type Sample = Awaited<ReturnType<typeof measurePage>> & { round: number; position: number };
type Target = { name: string; url: string; samples: Sample[] };

const columns = [
  ["ttfbMs", "TTFB (ms)"],
  ["fcpMs", "FCP (ms)"],
  ["lcpMs", "LCP (ms)"],
  ["cls", "CLS"],
  ["ttiProxyMs", "TTI proxy (ms)"],
] as const;

function summarize(samples: Sample[]) {
  return columns.map(([key, label]) => {
    const values = samples
      .map((sample) => sample[key])
      .filter((value) => value !== null)
      .toSorted((a, b) => a - b);
    const count = values.length;
    const middle = Math.floor(count / 2);
    const upper = values[middle];
    const median =
      upper === undefined ? null : (upper + (values[Math.ceil(count / 2) - 1] ?? upper)) / 2;
    return { key, label, median, count };
  });
}

function markdownCell(name: string) {
  return name
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "&#124;")
    .replace(/[\\`*_[\]]/g, "\\$&");
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const details = error instanceof AggregateError ? (error.errors as unknown[]) : [error.cause];
  return [
    error.message || error.name,
    ...details.filter((item) => item !== undefined).map(describeError),
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: "string", multiple: true },
      rounds: { type: "string", default: "3" },
      "observe-ms": { type: "string", default: "20000" },
      "ready-selector": { type: "string", default: "body" },
      gateway: { type: "string", multiple: true },
      out: { type: "string", default: "playwright-report/perf" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }

  const rounds = positiveInteger(values.rounds, "--rounds");
  const observeMs = positiveInteger(values["observe-ms"], "--observe-ms");
  const readySelector = values["ready-selector"];
  if (!values.out.trim()) throw new Error("--out requires a directory path");
  const urls = assignments(values.target ?? [], "--target");
  if (urls.size === 0) throw new Error("Provide at least one --target NAME=URL");
  const sockets = assignments(values.gateway ?? [], "--gateway");
  const targets: Target[] = Array.from(urls, ([name, value]) => ({
    name,
    url: targetUrl(name, value),
    samples: [],
  }));
  for (const [name, socket] of sockets) {
    if (!urls.has(name)) throw new Error(`Gateway "${name}" has no matching target`);
    try {
      await readGatewayProbe(socket);
    } catch (error) {
      throw new Error(`Gateway probe unavailable for "${name}"`, { cause: error });
    }
  }
  await mkdir(values.out, { recursive: true });

  const startedAt = new Date().toISOString();
  const browser = await chromium.launch();
  const browserVersion = browser.version();
  try {
    for (let round = 0; round < rounds; round++) {
      const offset = round % targets.length;
      const order = [...targets.slice(offset), ...targets.slice(0, offset)];
      for (const [index, target] of order.entries()) {
        console.log(`Round ${round + 1}/${rounds}: ${target.name}`);
        try {
          const metrics = await measurePage(browser, target.url, { observeMs, readySelector });
          target.samples.push({ round: round + 1, position: index + 1, ...metrics });
        } catch (error) {
          throw new Error(`Browser sample failed for "${target.name}" in round ${round + 1}`, {
            cause: error,
          });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const includeGateway = sockets.size > 0;
  const header = ["Target", ...columns.map(([, label]) => label)];
  if (includeGateway) header.push("Gateway CPU (ms/doc)", "Gateway sampled peak RSS (MiB)");
  const rows = [];
  const results = [];
  for (const target of targets) {
    const socket = sockets.get(target.name);
    let gateway = null;
    if (socket) {
      try {
        gateway = await measureGateway(target.url, socket);
      } catch (error) {
        throw new Error(`Gateway sample failed for "${target.name}"`, { cause: error });
      }
    }
    const summary = summarize(target.samples);
    results.push({ ...target, summary, gateway });
    const cells = summary.map(({ key, median, count }) => {
      if (median === null) return "—";
      const value = median.toFixed(key === "cls" ? 3 : 1);
      return count === rounds ? value : `${value} (${count}/${rounds})`;
    });
    if (includeGateway) {
      cells.push(
        gateway?.cpuMsPerDocument.toFixed(2) ?? "—",
        gateway ? (gateway.peakRssBytes / 1024 ** 2).toFixed(1) : "—",
      );
    }
    rows.push([markdownCell(target.name), ...cells]);
  }
  const report = {
    startedAt,
    browserVersion,
    host: { platform: platform(), release: release(), arch: arch() },
    settings: {
      ...profile,
      rounds,
      observeMs,
      readySelector,
      gateway: includeGateway ? gatewayProfile : null,
    },
    targets: results,
  };
  const table = [header, header.map(() => "---"), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
  const markdown = `# Performance comparison

Browser medians from ${rounds} cold visit(s) per target. Each visit has a ${observeMs} ms observation window.
Partial medians show the number of available samples. A dash indicates an unavailable metric.

${table}
`;
  await Promise.all([
    writeFile(join(values.out, "comparison.json"), JSON.stringify(report, null, 2) + "\n"),
    writeFile(join(values.out, "comparison.md"), markdown),
  ]);
  console.log(`Wrote comparison.json and comparison.md to ${values.out}`);
}

try {
  await main();
} catch (error) {
  console.error(describeError(error));
  process.exitCode = 1;
}
