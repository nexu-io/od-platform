import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { isRecord } from "../../registry/motion-delivery.ts";
import { sha256 } from "./contract-index.ts";
import { tempDirectory } from "./temp-directory.ts";

const version = "1.42.0";
const policy = "{}\n";

function run(executable: string, args: string[], timeout: number, cwd: string) {
  const start = performance.now();
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    cwd,
    env: {},
  });
  return {
    command: args,
    exitCode: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message ?? null,
    elapsedMs: performance.now() - start,
  };
}

type Execution = ReturnType<typeof run>;
type Finding = Record<string, unknown>;

function findings(result: Execution, diff: boolean): Finding[] | null {
  if (result.error || result.signal || ![0, 1].includes(result.exitCode!)) return null;
  try {
    const rows: unknown = JSON.parse(result.stdout);
    if (
      !Array.isArray(rows) ||
      !rows.every(
        (row: unknown) =>
          isRecord(row) &&
          typeof row.id === "string" &&
          (!diff ||
            (typeof row.text === "string" &&
              typeof row.level === "number" &&
              [2, 3].includes(row.level))),
      )
    )
      return null;
    return rows;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    return null;
  }
}

function snapshot(path: string, label: string) {
  try {
    return { bytes: readFileSync(path), error: null };
  } catch (error) {
    return {
      bytes: null,
      error:
        isRecord(error) && error.code === "ENOENT"
          ? `Missing ${label}`
          : `Cannot read ${label}: ${String(error)}`,
    };
  }
}

export function compareHttpShadow(
  base: string,
  head: string,
  baseCommit: string,
  headCommit: string,
  executable: string,
  timeout = 30_000,
) {
  if (![baseCommit, headCommit].every((commit) => /^[a-f0-9]{40}$/.test(commit)))
    throw new Error("Expected exact base and head Git commits");
  const start = performance.now();
  const tool = resolve(executable);
  const before = snapshot(base, "base snapshot");
  const after = snapshot(head, "head snapshot");
  const report = {
    schemaVersion: 1,
    mode: "shadow",
    base: { commit: baseCommit, sha256: before.bytes ? sha256(before.bytes) : null },
    head: { commit: headCommit, sha256: after.bytes ? sha256(after.bytes) : null },
    tool: {
      name: "oasdiff",
      version,
      configSha256: sha256(policy),
      binarySha256: null as string | null,
      identity: null as Execution | null,
    },
    validation: [] as { side: string; execution: Execution }[],
    comparison: null as Execution | null,
    findings: [] as Finding[],
    verdict: "indeterminate" as "compatible" | "incompatible" | "indeterminate",
    reason: "",
  };
  const finish = () => ({ ...report, elapsedMs: performance.now() - start });
  if (!before.bytes || !after.bytes) {
    report.reason = before.error ?? after.error ?? "Missing snapshot";
    return finish();
  }
  const binary = snapshot(tool, "tool binary");
  if (!binary.bytes) {
    report.reason = `Expected oasdiff ${version}`;
    return finish();
  }
  report.tool.binarySha256 = sha256(binary.bytes);
  using temporary = tempDirectory("od-http-shadow-");
  const config = join(temporary.path, "policy.json");
  writeFileSync(config, policy);
  const flags = ["--config", config, "--allow-external-refs=false", "--format", "json"];
  const identity = run(tool, ["--version"], timeout, temporary.path);
  report.tool.identity = identity;
  if (
    identity.exitCode !== 0 ||
    identity.error ||
    identity.signal ||
    identity.stdout.trim() !== `oasdiff version ${version}`
  ) {
    report.reason = `Expected oasdiff ${version}`;
    return finish();
  }
  const inputs = [join(temporary.path, "base.json"), join(temporary.path, "head.json")];
  writeFileSync(inputs[0]!, before.bytes);
  writeFileSync(inputs[1]!, after.bytes);
  for (const [index, path] of inputs.entries()) {
    const execution = run(
      tool,
      ["validate", path, ...flags, "--fail-on", "ERR"],
      timeout,
      temporary.path,
    );
    const side = index === 0 ? "base" : "head";
    report.validation.push({ side, execution });
    if (execution.exitCode !== 0 || !findings(execution, false)) {
      report.reason = `Invalid ${side} snapshot or validator output`;
      return finish();
    }
  }
  const comparison = run(
    tool,
    ["breaking", ...inputs, ...flags, "--fail-on", "WARN"],
    timeout,
    temporary.path,
  );
  report.comparison = comparison;
  const rows = findings(comparison, true);
  if (!rows || (comparison.exitCode === 0) !== (rows.length === 0)) {
    report.reason = "Invalid diff execution or output";
    return finish();
  }
  report.findings = rows;
  report.verdict = rows.length ? "incompatible" : "compatible";
  return finish();
}
