import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const serial = manifest.scripts["check:serial"]!.split(" && ");

function run(failure = "", ci = false) {
  using dir = tempDirectory("od-check-");
  const cli = join(dir.path, "pnpm.cjs");
  writeFileSync(
    cli,
    `const step = process.argv[2];
     if (step === ${JSON.stringify(failure)}) {
       console.log("first line");
       process.stderr.write("last line");
       process.exitCode = 7;
     }`,
  );
  return spawnSync(process.execPath, [join(root, "scripts/check.ts")], {
    cwd: dir.path,
    env: { npm_execpath: cli, CI: String(ci) },
    encoding: "utf8",
    timeout: 15000,
  });
}

it("runs every serial check once and prepares all build outputs first", () => {
  const result = run();
  expect(result.status).toBe(0);
  const commands = Array.from(result.stdout.matchAll(/^\[\w+\] (pnpm .+)$/gm), (match) => match[1]);
  expect(commands.slice(0, 3)).toEqual(serial.slice(0, 3));
  expect(commands.toSorted()).toEqual(serial.toSorted());
  expect(result.stdout.match(/exit 0/g)).toHaveLength(5);
});

it("stops before the parallel groups if verification fails", () => {
  const result = run("verify");
  expect(result.status).toBe(7);
  expect(result.stdout).not.toContain("format:check");
  expect(result.stdout).not.toContain("pnpm test");
});

it("reports a failed group with both streams and waits for the other groups", () => {
  const result = run("contract:pack");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("[packages/contract:pack] first line");
  expect(result.stderr).toContain("[packages/contract:pack] last line");
  expect(result.stdout).not.toContain("dev-runtime:pack");
  expect(result.stdout).toContain("[packages] exit 7");
  expect(result.stdout.match(/exit 0/g)).toHaveLength(4);
  expect(result.stdout).toContain("pnpm api:check");
});

it("runs the original serial chain in CI", () => {
  const result = run("check:serial", true);
  expect(result.status).toBe(7);
  expect(result.stdout).toContain("pnpm check:serial");
  expect(result.stdout).not.toContain("pnpm verify");
});
