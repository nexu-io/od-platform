#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { registrationDraft, generateRegistration } from "./register.ts";

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      manifest: { type: "string" },
      platform: { type: "string", default: "." },
      check: { type: "boolean" },
      tier: { type: "string", default: "L2" },
      budget: { type: "string", default: "102400" },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1) throw new Error("expected register, generate or check");
  const root = resolve(values.platform);
  if (command === "generate") {
    console.log(
      JSON.stringify(values.check ? registrationDraft(root) : generateRegistration(root), null, 2),
    );
  } else {
    if (!values.manifest) throw new Error("--manifest is required");
    const manifest = resolve(values.manifest);
    if (command === "register" && values.check) {
      console.log(JSON.stringify(registrationDraft(root, manifest), null, 2));
    } else if (command === "check") {
      const tier = values.tier;
      if (tier !== "L0" && tier !== "L1" && tier !== "L2") throw new Error("invalid tier");
      const budget = Number(values.budget);
      if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("invalid budget");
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
} catch (error) {
  console.error(`od-app: ${error instanceof Error ? error.message : "check failed"}`);
  process.exitCode = 1;
}
