import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { digest } from "../apps/gateway/src/motion-metadata.ts";
import manifest from "../fixtures/product-alpha/open-design.json" with { type: "json" };
import {
  motionReleaseBase,
  sharedSpecifiers,
  SHARED_BUILD_FILE,
} from "../registry/motion-delivery.ts";
import { checkMotionSamples } from "./check-motion-samples.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const entry = "entry.js";
const script = "/assets/shell-12345678.js";
const fallback = "/assets/local.js";
const route = (modules: string[]) => ({
  modules: [entry, ...modules],
  styles: ["entry.css", "view.css"],
  preload: [entry],
});
const body = {
  schema: 1,
  source: "a".repeat(40),
  manifest: { ...manifest, name: "motion" },
  entry,
  entryStyles: ["entry.css"],
  shared: {},
  routes: { default: route([]), explore: route(["a.js", "b.js", "c.js"]), editor: route(["d.js"]) },
  files: Object.fromEntries(
    [entry, "entry.css", "view.css", "lazy.js", "a.js", "b.js", "c.js", "d.js"].map((file) => [
      file,
      digest(file),
    ]),
  ),
};
const version = digest(JSON.stringify(body));
const prefix = motionReleaseBase(version);

function matrix() {
  const rows = [];
  for (const engine of ["chromium", "webkit"]) {
    for (const scenario of ["guest", "signed", "editor"]) {
      for (const mode of ["candidate", "b4"]) {
        for (let run = 0; run < 7; run++) {
          const editor = scenario === "editor";
          const graph = editor ? body.routes.editor : body.routes.explore;
          const paths = [
            editor ? "/motion/editor/fixture" : "/motion/explore",
            script,
            ...(mode === "candidate"
              ? [...graph.styles, ...graph.modules].map((file) => prefix + file)
              : [fallback]),
          ];
          rows.push({
            engine,
            scenario,
            mode,
            run,
            network: "weak",
            cache: "cold",
            cpuRate: engine === "chromium" ? 4 : 1,
            lcp: 100,
            actionMs: 200,
            errors: [],
            actionError: null as string | null,
            resourceEntries: paths.map((path) => ({
              path,
              initiator: "navigation",
              protocol: "h2",
            })),
            networkLog: paths.map<{ path: string; status?: number; bytes?: number }>((path) => ({
              path,
              status: 200,
              bytes: 10,
            })),
          });
        }
      }
    }
  }
  return rows;
}

function fixture(root: string) {
  mkdirSync(join(root, "files"));
  for (const file of Object.keys(body.files)) writeFileSync(join(root, "files", file), file);
  writeFileSync(join(root, "release.json"), JSON.stringify({ ...body, version }));
  writeFileSync(
    join(root, ".od-startup.json"),
    JSON.stringify({ motion: { preload: [fallback] } }),
  );
  const offer = { specVersion: "1", capabilities: [] };
  const host = {
    schema: 1,
    files: { [script]: digest(script) },
    offers: { connected: offer, standalone: offer },
    imports: Object.fromEntries(
      sharedSpecifiers.map((name) => [name, { url: script, version: "1.0.0" }]),
    ),
  };
  writeFileSync(
    join(root, SHARED_BUILD_FILE),
    JSON.stringify({ ...host, fingerprint: digest(JSON.stringify(host)) }),
  );
  const rows = matrix();
  const samples = join(root, "samples.jsonl");
  return {
    rows,
    check(expected = version) {
      writeFileSync(samples, rows.map((row) => JSON.stringify(row)).join("\n"));
      return checkMotionSamples(samples, root, root, expected);
    },
  };
}

it("accepts a small release graph and counts rejected attempts separately", () => {
  using temp = tempDirectory("motion-samples-");
  const { rows, check } = fixture(temp.path);
  rows.push({ ...rows[0]!, run: 7, actionError: "failed" });
  expect(check()).toEqual({ valid: 84, rejected: 1, verifiedFiles: 7 });
});

it("allows a pending lazy request but requires completed static imports", () => {
  using temp = tempDirectory("motion-samples-");
  const { rows, check } = fixture(temp.path);
  const log = rows[0]!.networkLog;
  const pending = { path: prefix + "lazy.js", bytes: 0 };
  log.push(pending);
  expect(check().verifiedFiles).toBe(8);
  writeFileSync(join(temp.path, "files", "lazy.js"), "changed");
  expect(() => check()).toThrow("hash mismatch");
  pending.path = prefix + "unknown.js";
  expect(() => check()).toThrow("outside the pinned");
  pending.path = prefix + "view.css";
  expect(() => check()).toThrow("Failed Motion transfer");
  pending.path = prefix + entry;
  expect(() => check()).toThrow("Failed Motion transfer");
});

it.each([
  ["missing module", "Missing cold script or route resource"],
  ["missing style", "Missing cold script or route resource"],
  ["missing route CSS", "Missing cold script or route resource"],
  ["cached B4", "Failed Motion transfer"],
  ["empty B4", "Missing cold shell scripts"],
  ["truncated B4", "Missing cold script or route resource"],
  ["wrong host", "Invalid Motion host"],
  ["extra release", "outside the pinned"],
  ["unknown asset", "outside the pinned"],
  ["fallback", "B7 loaded packaged"],
  ["remote", "B4 loaded remote"],
  ["failed action", "seven valid visits"],
  ["missing action", "action evidence"],
  ["duplicate", "Repeated Motion visit"],
  ["changed file", "hash mismatch"],
  ["unknown schema", "Invalid Motion release metadata"],
  ["wrong pin", "digest"],
])("rejects %s", (scenario, reason) => {
  using temp = tempDirectory("motion-samples-");
  const { rows, check } = fixture(temp.path);
  const first = rows[0]!;
  const packaged = rows[7]!;
  if (scenario === "cached B4") packaged.networkLog[1]!.status = 304;
  if (scenario === "empty B4") packaged.resourceEntries.splice(1);
  if (scenario === "truncated B4") packaged.networkLog.splice(1);
  if (scenario === "wrong host") writeFileSync(join(temp.path, SHARED_BUILD_FILE), "{}");
  if (scenario === "missing style") first.networkLog.splice(2, 1);
  if (scenario === "missing route CSS") {
    first.networkLog.splice(3, 1);
    first.resourceEntries.splice(3, 1);
  }
  if (scenario === "missing module") first.resourceEntries.pop();
  if (scenario === "extra release")
    first.networkLog.push({ path: motionReleaseBase("0".repeat(64)) + entry, status: 200 });
  if (scenario === "unknown asset")
    first.networkLog.push({ path: prefix + "unknown.js", status: 200 });
  if (scenario === "fallback") first.networkLog.push({ path: fallback, status: 200 });
  if (scenario === "remote") rows[7]!.networkLog.push({ path: prefix + entry, status: 200 });
  if (scenario === "failed action") first.actionError = "failed";
  if (scenario === "missing action") first.actionMs = 0;
  if (scenario === "duplicate") first.run = 1;
  if (scenario === "changed file") writeFileSync(join(temp.path, "files", entry), "changed");
  let expected = scenario === "wrong pin" ? "0".repeat(64) : version;
  if (scenario === "unknown schema") {
    const other = { ...body, schema: 2 };
    expected = digest(JSON.stringify(other));
    writeFileSync(join(temp.path, "release.json"), JSON.stringify({ ...other, version: expected }));
  }
  expect(() => check(expected)).toThrow(reason);
});
