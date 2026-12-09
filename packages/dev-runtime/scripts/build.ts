import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import contracts from "@opendesignai/contracts/package.json" with { type: "json" };
import pkg from "@opendesignai/dev-runtime/package.json" with { type: "json" };
import sdk from "../../shell-sdk/package.json" with { type: "json" };
import { shellOffer } from "../../../apps/shell/src/shell-offer.ts";
import { devRuntimeShellEnv } from "../../../scripts/lib/env.ts";
import { pnpm } from "../../../scripts/lib/pnpm.ts";
import { assertPublicTree } from "../../../scripts/lib/public-tree.ts";
import type { ShellMeta } from "../src/shell-meta.ts";

const dir = resolve(import.meta.dirname, "..");
const root = resolve(dir, "../..");
const dist = join(dir, "dist");
rmSync(dist, { recursive: true, force: true });
pnpm(
  [
    "--filter",
    "@opendesignai/shell",
    "exec",
    "vite",
    "build",
    "--base",
    "/__od/shell/",
    "--outDir",
    join(dist, "shell"),
    "--emptyOutDir",
  ],
  root,
  "inherit",
  devRuntimeShellEnv(),
);

const meta: ShellMeta = {
  devRuntimeVersion: pkg.version,
  contractsVersion: contracts.version,
  sdkVersion: sdk.version,
  contractIndexSha256: createHash("sha256")
    .update(readFileSync(join(root, "registry/contract-index.json")))
    .digest("hex"),
  offer: shellOffer(),
  offerWithProductService: shellOffer("/service"),
};
writeFileSync(join(dist, "shell-meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
pnpm(["exec", "tsdown"], dir);
assertPublicTree(dist);
