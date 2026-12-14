import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const serial = manifest.scripts["check:serial"]!.split(" && ");

function fixture(source: string, ci = false) {
  using dir = tempDirectory("od-check-");
  const cli = join(dir.path, "pnpm.cjs");
  if (source) writeFileSync(cli, source);
  return spawnSync(process.execPath, [join(root, "scripts/check.ts")], {
    cwd: dir.path,
    env: { npm_execpath: source ? cli : join(dir.path, "missing-pnpm"), CI: String(ci) },
    encoding: "utf8",
    timeout: 15000,
  });
}

function run(failure = "", ci = false) {
  return fixture(
    `const step = process.argv[2];
     if (step === ${JSON.stringify(failure)}) {
       console.log("first line");
       process.stderr.write("last line");
       process.exitCode = 7;
     }`,
    ci,
  );
}

it("runs every serial check once and prepares all build outputs first", () => {
  const result = run();
  expect(result.status).toBe(0);
  const commands = Array.from(result.stdout.matchAll(/^\[\w+\] (pnpm .+)$/gm), (match) => match[1]);
  expect(commands.slice(0, 3)).toEqual(serial.slice(0, 3));
  expect(commands.toSorted()).toEqual(serial.toSorted());
  expect(result.stdout.match(/exit 0/g)).toHaveLength(5);
});

it("times each local step and keeps advisory failures out of the result", () => {
  const result = fixture(`
    const [step, ...args] = process.argv.slice(2);
    if (step === "test") {
      console.log(args.join(" "));
      const file = args.find(a => a.startsWith("--outputFile=")).slice(13);
      const result = { name: process.cwd() + "/case.test.ts", status: "passed", startTime: 10, endTime: 22 };
      const duplicate = { ...result, name: "duplicate.ts" };
      require("node:fs").writeFileSync(file, JSON.stringify({ success: true, testResults: [
        result, duplicate, duplicate, { ...result, name: "../outside.ts" },
        { ...result, name: "failed.ts", status: "failed" }
      ] }));
    }
    if (step === "exec") {
      const sample = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      console.log(args.join(" "), sample.profile, sample.load, sample.metrics["file/case.test.ts"]);
      console.log(Object.keys(sample.metrics).toSorted().join(","));
      process.exitCode = 9;
    }`);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "--reporter=default --reporter=./scripts/check-json-reporter.ts --outputFile=",
  );
  const output = /--outputFile=(.+)/.exec(result.stdout)?.[1];
  expect(output).toBeTruthy();
  expect(existsSync(output!)).toBe(false);
  expect(result.stdout).toContain("od-harness perf report - od-platform-full-parallel-warm/");
  expect(result.stdout).toMatch(process.platform === "win32" ? /unknown 12/ : /(normal|busy) 12/);
  const ids = serial.map((command) => "command/" + command.split(" ")[1]);
  expect(result.stdout).toContain(
    [...ids, "command/check", "file/case.test.ts"].toSorted().join(","),
  );
  expect(result.stderr).toContain("report unavailable");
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
  expect(result.stderr).toBe("last line");
  expect(result.stdout).not.toContain("pnpm verify");
});

it("reports a missing pnpm executable as a failed command", () => {
  const result = fixture("");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("ENOENT");
});

it.skipIf(process.platform === "win32")("forwards interrupts to grandchildren", () => {
  const result = fixture(`
    require("node:child_process").spawn(process.execPath, ["-e", \`
      process.on("SIGINT", () => {
        console.log("grandchild interrupted");
        clearTimeout(deadline);
      });
      const deadline = setTimeout(() => process.exitCode = 1, 5000);
      process.kill(\${process.ppid}, "SIGINT");
    \`], { stdio: "inherit" });
  `);
  expect(result.status).toBe(130);
  expect(result.stdout).toContain("grandchild interrupted");
  expect(result.stdout).not.toContain("format:check");
});
