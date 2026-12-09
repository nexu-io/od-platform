import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertIndex, json } from "./lib/contract-index.ts";
import { shadowControls, summarizeShadowControls } from "./lib/http-shadow-controls.ts";
import { compareHttpShadow } from "./lib/http-shadow.ts";

const [executable, sourceCommit, output, ...extra] = process.argv.slice(2);
if (!executable || !sourceCommit || !/^[a-f0-9]{40}$/.test(sourceCommit) || !output || extra.length)
  throw new Error(
    "Usage: measure-http-shadow.ts <oasdiff> <exact source commit> <output directory>",
  );
mkdirSync(output, { recursive: true });
const { base, cases } = shadowControls();
const before = join(output, "base.json");
writeFileSync(before, json(base));
const samples = cases.map(({ spec, ...control }) => {
  const after = join(output, `${control.id}.json`);
  writeFileSync(after, json(spec));
  const report = compareHttpShadow(before, after, sourceCommit, sourceCommit, executable);
  writeFileSync(
    join(output, `${control.id}.result.json`),
    json({ kind: "synthetic-control", ...control, report }),
  );
  return {
    ...control,
    actual: report.verdict,
    tool: {
      name: report.tool.name,
      version: report.tool.version,
      binarySha256: report.tool.binarySha256,
      configSha256: report.tool.configSha256,
    },
    reason: report.reason,
    findings: report.findings.map((finding) => finding.id),
    elapsedMs: report.elapsedMs,
    baseSha256: report.base.sha256,
    headSha256: report.head.sha256,
  };
});
const tool = samples[0]!.tool;
for (const sample of samples) assertIndex(tool, sample.tool, "control tool identity");
const result = {
  schemaVersion: 1,
  kind: "synthetic-controls",
  sourceCommit,
  tool,
  samples,
  metrics: summarizeShadowControls(samples),
};
writeFileSync(join(output, "samples.json"), json(result));
process.stdout.write(json(result.metrics));
