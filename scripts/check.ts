import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import type { JsonTestResults } from "vitest/node";
import { npmExecPath, runningInCi } from "./lib/env.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const pnpm = npmExecPath?.includes("pnpm") ? npmExecPath : "pnpm";
const nodeCli = /\.[cm]?js$/.test(pnpm);
const groups = {
  test: ["test"],
  types: ["typecheck", "size:first-load", "campaigns:check", "api:check"],
  scaffold: ["app-scaffold:pack"],
  packages: ["contract:pack", "desktop-host:pack", "dev-runtime:pack", "license:check"],
  knip: ["knip"],
};
const windows = process.platform === "win32";
const active = new Map<number, NodeJS.Timeout | undefined>();
let interrupted = 0;
const metrics: Record<string, number> = {};

function prepareReport() {
  if (runningInCi) return;
  try {
    return tempDirectory("od-platform-check-");
  } catch {
    console.warn("Performance: could not prepare a temporary directory.");
  }
}

const report = prepareReport();
const vitest = report && join(report.path, "vitest.json");
const started = performance.now();
const load = windows
  ? "unknown"
  : (loadavg()[0] ?? 0) >= availableParallelism()
    ? "busy"
    : "normal";

function recordFiles(file: string) {
  try {
    const root = realpathSync.native(".");
    const results: JsonTestResults = JSON.parse(readFileSync(file, "utf8"));
    if (!results.success) return;
    const seen = new Set<string>();
    for (const test of results.testResults) {
      if (test.status !== "passed" || !(test.startTime > 0 && test.endTime > test.startTime))
        continue;
      const path = relative(root, test.name);
      if (!path || isAbsolute(path) || path.startsWith(".." + sep)) continue;
      const id = "file/" + path.split(sep).join("/");
      if (seen.has(id)) delete metrics[id];
      else metrics[id] = test.endTime - test.startTime;
      seen.add(id);
    }
  } catch {
    console.warn("Performance: could not import Vitest timings.");
  }
}

function showTimings() {
  const profile = [
    "od-platform-full-parallel-warm",
    process.platform,
    process.arch,
    availableParallelism(),
    "node" + process.versions.node.split(".")[0],
  ].join("/");
  const runId = randomUUID();
  if (vitest) recordFiles(vitest);
  const args = ["exec", "od-harness", "perf", "report", "-"];
  const result = spawnSync(nodeCli ? process.execPath : pnpm, nodeCli ? [pnpm, ...args] : args, {
    input: JSON.stringify({ success: true, profile, run: runId, source: runId, load, metrics }),
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 10000,
  });
  if (result.status !== 0) console.warn("Performance: report unavailable.");
}

function stop(signal: "SIGINT" | "SIGTERM" | "SIGHUP") {
  if (interrupted) return;
  interrupted = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal];
  for (const pid of active.keys()) {
    if (windows) {
      spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"]);
      continue;
    }
    // A pnpm process can exit before its descendants release their pipes.
    const terminate = (how: NodeJS.Signals) => {
      try {
        process.kill(-pid, how);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
          console.error(error);
      }
    };
    terminate(signal);
    active.set(
      pid,
      setTimeout(() => {
        if (active.has(pid)) terminate("SIGKILL");
      }, 2000).unref(),
    );
  }
}
if (!windows) process.on("SIGHUP", () => stop("SIGHUP"));
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

async function run(group: string, steps: string[]) {
  for (const step of steps) {
    if (interrupted) return interrupted;
    const args = step.split(" ");
    console.log(`[${group}] pnpm ${step}`);
    if (step === "test" && vitest)
      args.push(
        "--reporter=default",
        "--reporter=./scripts/check-json-reporter.ts",
        "--outputFile=" + vitest,
      );
    const start = performance.now();
    const child = spawn(nodeCli ? process.execPath : pnpm, nodeCli ? [pnpm, ...args] : args, {
      detached: !windows,
      stdio: runningInCi ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    const pid = child.pid;
    if (pid) active.set(pid, undefined);
    const prefix = `[${group}/${args[0]}]`;
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      const output = stream === child.stdout ? process.stdout : process.stderr;
      createInterface({ input: stream }).on("line", (line) => output.write(`${prefix} ${line}\n`));
    }
    const code = await new Promise<number>((resolve) => {
      child.once("error", (error) => {
        console.error(prefix, error);
        resolve(1);
      });
      child.once("close", (status, signal) => {
        if (signal) console.error(prefix, signal);
        resolve(status ?? 1);
      });
    });
    if (pid) {
      clearTimeout(active.get(pid));
      active.delete(pid);
    }
    if (code !== 0) return code;
    if (!runningInCi) {
      const ms = Math.round(performance.now() - start);
      metrics["command/" + args[0]] = ms;
      console.log(prefix, ms, "ms");
    }
  }
  return 0;
}

async function check() {
  if (runningInCi) return run("ci", ["check:serial"]);
  // FF-22 in verify and the workspace build both replace the SDK and contracts dist directories.
  const setup = await run("prepare", ["verify --ci --base origin/main", "format:check", "build"]);
  if (setup || interrupted) return setup || interrupted;

  const results = await Promise.all(
    Object.entries(groups).map(async ([group, steps]) => ({
      group,
      code: await run(group, steps),
    })),
  );
  console.log("Check results");
  for (const { group, code } of results) console.log(`[${group}] exit ${code}`);
  return results.some(({ code }) => code !== 0) ? 1 : 0;
}

const result = await check();
process.exitCode = interrupted || result;
try {
  if (!runningInCi && process.exitCode === 0) {
    metrics["command/check"] = Math.round(performance.now() - started);
    showTimings();
  }
} catch {
  console.warn("Performance: report unavailable.");
} finally {
  try {
    report?.remove();
  } catch {
    console.warn("Performance: could not remove temporary files.");
  }
}
