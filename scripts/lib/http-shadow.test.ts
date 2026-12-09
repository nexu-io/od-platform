import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256 } from "./contract-index.ts";
import { compareHttpShadow } from "./http-shadow.ts";
import { tempDirectory } from "./temp-directory.ts";

const baseCommit = "a".repeat(40);
const headCommit = "b".repeat(40);

function fixture(root: string, output = "[]", exit = 0, validation = "[]", version = "1.42.0") {
  const base = join(root, "base.json");
  const head = join(root, "head.json");
  const executable = join(root, "oasdiff");
  writeFileSync(base, '{"old":true}\n');
  writeFileSync(head, '{"new":true}\n');
  writeFileSync(
    executable,
    `#!/usr/bin/env bash
[[ "$PWD" != "${root}" && -z "\${OASDIFF_CONFIG:-}" ]] || exit 2
if [[ "$1" != "--version" && "$*" != *"--config "* ]]; then exit 2; fi
case "$1" in
  --version) echo 'oasdiff version ${version}' ;;
  validate) echo '${validation}' ;;
  breaking) echo '${output}'; exit ${exit} ;;
  *) exit 2 ;;
esac
`,
  );
  chmodSync(executable, 0o700);
  return {
    base,
    head,
    executable,
    compare: () => compareHttpShadow(base, head, baseCommit, headCommit, executable),
  };
}

describe("HTTP compatibility shadow reporting", () => {
  it("records exact input bytes, revisions and flags for a compatible result", () => {
    using temporary = tempDirectory("od-shadow-");
    const { base, head, executable, compare } = fixture(temporary.path);
    const report = compare();
    expect(report).toMatchObject({
      mode: "shadow",
      base: { commit: baseCommit, sha256: sha256(readFileSync(base)) },
      head: { commit: headCommit, sha256: sha256(readFileSync(head)) },
      tool: { name: "oasdiff", version: "1.42.0", binarySha256: sha256(readFileSync(executable)) },
      verdict: "compatible",
    });
    expect(report.validation).toHaveLength(2);
    expect(report.comparison?.command).toEqual(
      expect.arrayContaining(["--allow-external-refs=false", "--fail-on", "WARN"]),
    );
  });
  it("reports a structurally valid breaking result without enforcing", () => {
    using temporary = tempDirectory("od-shadow-");
    const breaking = [{ id: "operation-removed", text: "Removed", level: 3 }];
    const report = fixture(temporary.path, JSON.stringify(breaking), 1).compare();
    expect(report.verdict).toBe("incompatible");
    expect(report.findings).toEqual(breaking);
  });
  it.each([
    ["{}", 0],
    ["not json", 0],
    ["[]", 1],
    ["[]", 2],
    ['[{"id":"removed","text":"Removed","level":"3"}]', 1],
    ['[{"id":"removed","text":"Removed","level":3}]', 0],
  ])("does not treat malformed diff or inconsistent exit as compatible (%s/%s)", (output, exit) => {
    using temporary = tempDirectory("od-shadow-");
    expect(fixture(temporary.path, output, exit).compare()).toMatchObject({
      verdict: "indeterminate",
      reason: "Invalid diff execution or output",
    });
  });
  it("reports missing base or head independently and refuses mutable Git refs", () => {
    using temporary = tempDirectory("od-shadow-");
    const { base, head, executable } = fixture(temporary.path);
    const missing = join(temporary.path, "missing.json");
    for (const [left, right, reason] of [
      [missing, head, "Missing base snapshot"],
      [base, missing, "Missing head snapshot"],
      [temporary.path, head, "Cannot read base snapshot"],
    ]) {
      const report = compareHttpShadow(left!, right!, baseCommit, headCommit, executable);
      expect(report.verdict).toBe("indeterminate");
      expect(report.reason).toContain(reason!);
    }
    expect(() => compareHttpShadow(base, head, "main", headCommit, executable)).toThrow(
      "exact base and head Git commits",
    );
  });
  it("uses the same resolved executable in an isolated cwd and environment", () => {
    using temporary = tempDirectory("od-shadow-relative-");
    const { base, head } = fixture(temporary.path);
    const cli = resolve("scripts/check-http-shadow.ts");
    const args = [base, head, baseCommit, headCommit, "oasdiff"];
    const result = execFileSync("env", ["OASDIFF_CONFIG=fixture", process.execPath, cli, ...args], {
      cwd: temporary.path,
      encoding: "utf8",
    });
    expect(JSON.parse(result)).toMatchObject({ verdict: "compatible" });
  });
  it("refuses wrong tool version, invalid validation output and unavailable tool", () => {
    using temporary = tempDirectory("od-shadow-");
    expect(fixture(temporary.path, "[]", 0, "[]", "0.0.0").compare()).toMatchObject({
      verdict: "indeterminate",
      reason: "Expected oasdiff 1.42.0",
    });
    const { base, head, compare } = fixture(temporary.path, "[]", 0, "{}");
    expect(compare()).toMatchObject({
      verdict: "indeterminate",
      reason: "Invalid base snapshot or validator output",
    });
    expect(
      compareHttpShadow(base, head, baseCommit, headCommit, join(temporary.path, "missing-tool")),
    ).toMatchObject({ verdict: "indeterminate", reason: "Expected oasdiff 1.42.0" });
  });
});
