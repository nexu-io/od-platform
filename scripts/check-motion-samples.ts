import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readMotionRelease } from "../apps/gateway/src/motion-metadata.ts";
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { isRecord, MOTION_RELEASES_PATH, motionReleaseBase } from "../registry/motion-delivery.ts";
import { fileSha256 } from "./lib/gateway-inventory.ts";

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function fallbackEntries(host: string) {
  const startup = read(join(host, STARTUP_ASSET));
  const paths = isRecord(startup) && isRecord(startup.motion) && startup.motion.preload;
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    !paths.every(
      (path) => typeof path === "string" && path.startsWith("/assets/") && path.endsWith(".js"),
    )
  ) {
    throw new Error("Missing packaged Motion fallback entries");
  }
  return new Set<string>(paths);
}

function samplePaths(entries: unknown, required: Set<string> | undefined, editor: boolean) {
  if (!Array.isArray(entries) || !entries.length) throw new Error("Missing Motion observations");
  const first = entries[0];
  if (!isRecord(first) || typeof first.path !== "string") throw new Error("Missing navigation");
  const route = new URL(first.path, "https://localhost").pathname;
  if (
    (editor ? !/^\/motion\/editor\/[^/]+$/.test(route) : route !== "/motion/explore") ||
    (required ? first.status !== 200 : first.initiator !== "navigation" || first.protocol !== "h2")
  )
    throw new Error("Unexpected Motion navigation");
  return new Set(
    entries.map((entry) => {
      if (!isRecord(entry) || typeof entry.path !== "string") throw new Error("Invalid resource");
      const path = new URL(entry.path, "https://localhost").pathname;
      const pending = entry.status === undefined && entry.end === undefined && entry.bytes === 0;
      if (
        required &&
        path.startsWith(MOTION_RELEASES_PATH) &&
        entry.status !== 200 &&
        (!pending || required.has(path))
      ) {
        throw new Error("Failed Motion transfer");
      }
      return path;
    }),
  );
}

export function checkMotionSamples(
  samples: string,
  artifact: string,
  host: string,
  expected: string,
) {
  const release = readMotionRelease(read(join(artifact, "release.json")));
  if (release.version !== expected) throw new Error("Unexpected Motion release digest");
  const prefix = motionReleaseBase(expected);
  const fallback = fallbackEntries(host);
  const verified = new Set<string>();
  const cells = new Map<string, Set<number>>();
  let rejected = 0;
  for (const line of readFileSync(samples, "utf8").trim().split("\n")) {
    const row: unknown = JSON.parse(line);
    if (!isRecord(row)) throw new Error("Invalid Motion sample");
    const { engine, scenario, mode, run, lcp, actionMs, errors } = row;
    if (
      (engine !== "chromium" && engine !== "webkit") ||
      (scenario !== "guest" && scenario !== "signed" && scenario !== "editor") ||
      (mode !== "b4" && mode !== "candidate") ||
      row.network !== "weak" ||
      row.cache !== "cold" ||
      row.cpuRate !== (engine === "chromium" ? 4 : 1) ||
      typeof run !== "number" ||
      !Number.isSafeInteger(run) ||
      run < 0 ||
      !Array.isArray(errors)
    )
      throw new Error("Unexpected Motion sample cell");
    if (row.error || errors.length || row.actionError) {
      rejected++;
      continue;
    }
    if (
      row.actionError !== null ||
      typeof lcp !== "number" ||
      !Number.isFinite(lcp) ||
      lcp <= 0 ||
      typeof actionMs !== "number" ||
      !Number.isFinite(actionMs) ||
      actionMs <= 0
    )
      throw new Error("Missing LCP or action evidence");
    const key = [engine, scenario, mode].join("/");
    const runs = cells.get(key) ?? new Set<number>();
    if (runs.has(run)) throw new Error("Repeated Motion visit");
    runs.add(run);
    cells.set(key, runs);
    const editor = scenario === "editor";
    const graph = release.routes[editor ? "editor" : "explore"];
    const required = new Set(graph.modules.map((file) => prefix + file));
    for (const paths of [
      samplePaths(row.resourceEntries, undefined, editor),
      samplePaths(row.networkLog, required, editor),
    ]) {
      for (const path of paths) {
        if (mode === "candidate" && fallback.has(path))
          throw new Error("B7 loaded packaged Motion");
        if (!path.startsWith(MOTION_RELEASES_PATH)) continue;
        if (mode === "b4") throw new Error("B4 loaded remote Motion");
        const file = path.slice(prefix.length);
        if (!path.startsWith(prefix) || !Object.hasOwn(release.files, file)) {
          throw new Error("Resource outside the pinned Motion release");
        }
        if (verified.has(file)) continue;
        if (fileSha256(join(artifact, "files", file)) !== release.files[file]) {
          throw new Error("Motion artifact hash mismatch");
        }
        verified.add(file);
      }
      if (mode === "candidate" && [...required].some((path) => !paths.has(path))) {
        throw new Error("Missing Motion route module");
      }
    }
  }
  if (cells.size !== 12 || [...cells.values()].some((runs) => runs.size !== 7)) {
    throw new Error(`Require seven valid visits per Motion cell (${rejected} rejected)`);
  }
  return { valid: cells.size * 7, rejected, verifiedFiles: verified.size };
}

if (import.meta.main) {
  const [samples, artifact, host, expected, extra] = process.argv.slice(2);
  if (!samples || !artifact || !host || !expected || extra !== undefined) {
    throw new Error(
      "Supply samples.jsonl, Motion artifact, remote shell and expected release digest",
    );
  }
  console.log(JSON.stringify(checkMotionSamples(samples, artifact, host, expected)));
}
