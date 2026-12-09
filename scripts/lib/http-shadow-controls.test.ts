import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { shadowControls, summarizeShadowControls } from "./http-shadow-controls.ts";
import { tempDirectory } from "./temp-directory.ts";

describe("shadow calibration controls", () => {
  it("has nine independently labeled mutations in each direction", () => {
    const { base, cases } = shadowControls();
    expect(cases.filter((row) => row.expected === "compatible")).toHaveLength(9);
    expect(cases.filter((row) => row.expected === "incompatible")).toHaveLength(9);
    expect(new Set(cases.map((row) => row.id)).size).toBe(18);
    expect(cases.every((row) => json(row.spec) !== json(base))).toBe(true);
    expect(new Set(cases.map((row) => json(row.spec))).size).toBe(18);
    expect(shadowControls()).toEqual({ base, cases });
  });
  it("keeps request-only mutations independent from response schemas", () => {
    const { base, cases } = shadowControls();
    for (const id of ["B02", "B05", "B06", "B07", "C04", "C05", "C06", "C07", "C08"]) {
      expect(
        cases.find((row) => row.id === id)!.spec.paths["/fixture/echo"].post.responses,
      ).toEqual(base.paths["/fixture/echo"].post.responses);
    }
  });
  it("keeps response-only controls independent from the request", () => {
    const { base, cases } = shadowControls();
    for (const id of ["B08", "B09"])
      expect(
        cases.find((row) => row.id === id)!.spec.paths["/fixture/echo"].post.requestBody,
      ).toEqual(base.paths["/fixture/echo"].post.requestBody);
  });
  it("retains CLI control samples and tool identity with a subprocess fixture", () => {
    using temporary = tempDirectory("od-shadow-controls-");
    const executable = join(temporary.path, "tool");
    writeFileSync(
      executable,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "oasdiff version 1.42.0"; else echo "[]"; fi\n',
    );
    chmodSync(executable, 0o700);
    const output = join(temporary.path, "samples");
    execFileSync(
      process.execPath,
      ["scripts/measure-http-shadow.ts", executable, "a".repeat(40), output],
      { stdio: "pipe" },
    );
    expect(JSON.parse(readFileSync(join(output, "samples.json"), "utf8"))).toMatchObject({
      kind: "synthetic-controls",
      tool: { version: "1.42.0", binarySha256: sha256(readFileSync(executable)) },
      metrics: { falseAllows: 9, indeterminate: 0 },
    });
  }, 30_000);
  it("separates incorrect comparisons from indeterminate evidence", () => {
    expect(
      summarizeShadowControls([
        { expected: "compatible", actual: "incompatible" },
        { expected: "incompatible", actual: "compatible" },
        { expected: "compatible", actual: "indeterminate" },
        { expected: "compatible", actual: "compatible" },
        { expected: "incompatible", actual: "incompatible" },
      ]),
    ).toEqual({
      compatibleControls: 3,
      breakingControls: 2,
      falseBlocks: 1,
      falseAllows: 1,
      indeterminate: 1,
    });
  });
});
