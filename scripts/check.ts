import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { npmExecPath, runningInCi } from "./lib/env.ts";

const pnpm = npmExecPath?.includes("pnpm") ? npmExecPath : "pnpm";
const nodeCli = /\.[cm]?js$/.test(pnpm);
const groups = {
  test: ["test"],
  types: ["typecheck", "size:first-load", "campaigns:check", "api:check"],
  scaffold: ["app-scaffold:pack"],
  packages: ["contract:pack", "dev-runtime:pack", "license:check"],
  knip: ["knip"],
};
const windows = process.platform === "win32";
const active = new Map<number, NodeJS.Timeout | undefined>();
let interrupted = 0;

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
