import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDirectory } from "./temp-directory.ts";

const workflow = readFileSync(".github/workflows/archive-contract-index.yml", "utf8");
const step = workflow.split(
  "      - name: Attach immutable contract evidence to the tag release\n",
)[1]!;
const script = step.split("        run: |\n")[1]!.replace(/^ {10}/gm, "");
const gh = `#!/bin/sh
printf '%s\\n' "$2" >> "$RUNNER_TEMP/gh-calls"
case "$2" in
  view)
    case "$SCENARIO" in
      missing) echo 'release not found' >&2; exit 1 ;;
      error) echo 'request timed out' >&2; exit 1 ;;
      draft) echo '{"isDraft":true,"assets":[]}' ;;
      partial|conflict) echo '{"isDraft":false,"assets":[{"name":"contract-index.json"}]}' ;;
      complete) echo '{"isDraft":false,"assets":[{"name":"contract-index.json"},{"name":"release-manifest.json"}]}' ;;
    esac ;;
  download)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --pattern) file="$2"; shift ;;
        --output) output="$2"; shift ;;
      esac
      shift
    done
    if [ "$SCENARIO" = conflict ]; then echo 'different' > "$output"; else cp "$RUNNER_TEMP/index/$file" "$output"; fi ;;
  create|upload) exit 0 ;;
  *) exit 1 ;;
esac
`;

function simulate(scenario: string) {
  using temporary = tempDirectory("od-index-archive-");
  const dir = temporary.path;
  mkdirSync(join(dir, "index"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), gh, { mode: 0o755 });
  writeFileSync(join(dir, "index/contract-index.json"), "index\n");
  writeFileSync(join(dir, "index/release-manifest.json"), "manifest\n");
  const result = spawnSync(
    "bash",
    [
      "-e",
      "-c",
      `export PATH="$1:$PATH" RUNNER_TEMP="$2" SCENARIO="$3" TAG=v1.0.0 REPO=example/platform\n${script}`,
      "archive",
      bin,
      dir,
      scenario,
    ],
    { encoding: "utf8" },
  );
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    calls: readFileSync(join(dir, "gh-calls"), "utf8").trim().split("\n"),
  };
}

describe("immutable contract index archive step", () => {
  it.each([
    ["missing", ["view", "create"]],
    ["partial", ["view", "download", "upload"]],
    ["complete", ["view", "download", "download"]],
  ])("completes %s releases without overwriting existing evidence", (scenario, calls) => {
    const result = simulate(scenario);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(calls);
  });

  it.each([
    ["error", ["view"], "refusing to create"],
    ["draft", ["view"], "has a draft release"],
    ["conflict", ["view", "download"], "already has different"],
  ])("fails closed for %s", (scenario, calls, diagnostic) => {
    const result = simulate(scenario);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual(calls);
    expect(result.output).toContain(diagnostic);
  });
});
