import { productBinding, type ProductManifest } from "@opendesignai/contracts";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { existsSync, readFileSync } from "node:fs";
import {
  checkArtifact,
  checkExports,
  checkPackageDependencies,
  checkSharedRanges,
  checkSource,
} from "./artifact.ts";
import {
  readJson,
  readManifest,
  readRegistration,
  checkTier,
  matchRegistration,
  validateRoutes,
  type Tier,
} from "./product.ts";
import { checkDevNegotiation } from "../negotiation.ts";
import { readShellMeta } from "../shell-meta.ts";

export async function checkApp(manifestPath: string, tier: Tier, budget: number) {
  const manifest = readManifest(manifestPath);
  checkTier(manifest, tier);
  const root = dirname(manifestPath);
  const pkg = readJson(resolve(root, "package.json")) as {
    name?: string;
    version?: string;
    exports?: Record<string, string>;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const entry = checkExports(root, manifestPath, manifest, pkg);
  checkPackageDependencies(pkg);
  checkSource(root);
  const binding = productBinding(manifest);
  let routes = [...new Set([binding.basePath, ...binding.nav.map(({ href }) => href)])];
  const config = resolve(root, "product.json");
  if (existsSync(config)) {
    const product = readRegistration(config);
    matchRegistration(manifest, product);
    if (product.pin.package !== pkg.name)
      throw new Error("pin.package must match package.json name");
    routes = product.smoke.routes;
    budget = Math.min(budget, product.smoke.firstLoadBudget.gzip);
  }
  validateRoutes(manifest.name, routes);
  const artifact = await checkArtifact(root, entry, budget, manifest.name);
  const require = createRequire(manifestPath);
  const installed = readJson(require.resolve("@opendesignai/contracts/package.json")) as {
    version: string;
  };
  const shell = readShellMeta();
  checkSharedRanges(pkg, {
    "@opendesignai/contracts": shell.contractsVersion,
    ...(shell.sdkVersion && { "@opendesignai/shell-sdk": shell.sdkVersion }),
  });
  const negotiation = checkDevNegotiation(manifest, shell, {
    manifestPath,
    productContractsVersion: installed.version,
  });
  const evidence = {
    manifestSha256: createHash("sha256").update(readFileSync(manifestPath)).digest("hex"),
    contractIndexSha256: shell.contractIndexSha256,
  };
  const base = {
    tier,
    evidence,
    schema: "pass",
    boundary: "pass",
    css: "pass",
    negotiation,
    artifact,
  };
  if (!negotiation.negotiation.load || negotiation.versionMismatch)
    return { ok: false, ...base, tck: [] };
  const tck = [];
  for (const route of routes) {
    const report = await mountRoute(manifest, entry, route);
    tck.push(report);
    if (!report.ok) return { ok: false, ...base, tck };
  }
  return { ok: true, ...base, tck };
}

interface RouteReport {
  route: string;
  ok: boolean;
  checks: { id: string; status: string; severity: string }[];
}

async function mountRoute(
  manifest: ProductManifest,
  entry: string,
  route: string,
): Promise<RouteReport> {
  const worker = new Worker(new URL("./mount-route.js", import.meta.url), {
    workerData: { manifest, entry, route },
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<RouteReport>((complete, reject) => {
      deadline = setTimeout(() => reject(new Error("route TCK timed out")), 30_000);
      worker.once("message", (report: RouteReport) => complete(report));
      worker.once("error", reject);
      worker.once("exit", (code) =>
        reject(new Error(`route TCK exited before reporting: ${code}`)),
      );
    });
  } finally {
    clearTimeout(deadline);
    await worker.terminate();
  }
}
