#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { registrationDraft, generateRegistration } from "./register.ts";

async function run() {
  const args = process.argv.slice(2);
  if (args[0] === "preview") {
    const { previewCommand } = await import("./preview.ts");
    console.log(JSON.stringify(await previewCommand(args.slice(1)), null, 2));
    return;
  }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      manifest: { type: "string" },
      platform: { type: "string", default: "." },
      check: { type: "boolean" },
      tier: { type: "string", default: "L2" },
      budget: { type: "string" },
    },
    args,
  });
  const [command] = positionals;
  if (positionals.length !== 1) throw new Error("expected register, generate, check or preview");
  const root = resolve(values.platform);
  if (command === "generate") {
    console.log(
      JSON.stringify(values.check ? registrationDraft(root) : generateRegistration(root), null, 2),
    );
  } else {
    if (!values.manifest) throw new Error("--manifest is required");
    const manifest = resolve(values.manifest);
    const budget = values.budget === undefined ? undefined : Number(values.budget);
    if (budget !== undefined && (!Number.isSafeInteger(budget) || budget <= 0))
      throw new Error("invalid budget");
    if (command === "register" && values.check) {
      const { Findings } = await import("./artifact.ts");
      const findings = new Findings();
      const draft = findings.collect(() => registrationDraft(root, manifest));
      const { inspectApp } = await import("./check.ts");
      const { artifact } = await inspectApp(manifest, undefined, budget, findings, root);
      console.log(JSON.stringify({ ...draft, artifact }, null, 2));
    } else if (command === "check") {
      const tier = values.tier;
      if (tier !== "L0" && tier !== "L1" && tier !== "L2") throw new Error("invalid tier");
      const { checkApp } = await import("./check.ts");
      const result = await checkApp(manifest, tier, budget);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    } else {
      throw new Error(
        "use register --manifest <path> --platform <checkout> --check; check --manifest <path> --tier L2; or generate --platform <checkout> --check",
      );
    }
  }
}

try {
  await run();
} catch (error) {
  console.error(`od-app: ${error instanceof Error ? error.message : "check failed"}`);
  process.exitCode = 1;
}
