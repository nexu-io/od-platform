import { productBinding, type ProductManifest } from "@opendesignai/contracts";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { existsSync, readFileSync } from "node:fs";
import { checkPackage, platformVersions } from "./check-package.ts";
import { checkSource, Findings } from "./artifact.ts";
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

export async function inspectApp(
  manifestPath: string,
  tier?: Tier,
  budget?: number,
  findings = new Findings(),
  platform?: string,
) {
  const manifest = readManifest(manifestPath);
  if (tier) findings.collect(() => checkTier(manifest, tier));
  const root = dirname(manifestPath);
  if (tier) findings.collect(() => checkSource(root, findings));
  const binding = productBinding(manifest);
  let routes = [...new Set([binding.basePath, ...binding.nav.map(({ href }) => href)])];
  const config = resolve(root, "product.json");
  const product = existsSync(config) ? findings.collect(() => readRegistration(config)) : undefined;
  if (product) {
    findings.collect(() => matchRegistration(manifest, product));
    routes = product.smoke.routes;
  }
  findings.collect(() => validateRoutes(manifest.name, routes));
  const shell = readShellMeta();
  const { entry, artifact } = await checkPackage(
    root,
    manifestPath,
    manifest,
    product,
    platform
      ? (findings.collect(() => platformVersions(platform)) ?? {})
      : {
          "@opendesignai/contracts": shell.contractsVersion,
          ...(shell.sdkVersion && { "@opendesignai/shell-sdk": shell.sdkVersion }),
        },
    findings,
    budget,
  );
  return { manifest, routes, shell, entry, artifact };
}

export async function checkApp(manifestPath: string, tier: Tier, budget?: number) {
  const { manifest, routes, shell, entry, artifact } = await inspectApp(manifestPath, tier, budget);
  const require = createRequire(manifestPath);
  const installed = readJson(require.resolve("@opendesignai/contracts/package.json")) as {
    version: string;
  };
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
    try {
      tck.push(await mountRoute(manifest, entry, route));
    } catch (error) {
      tck.push({
        route,
        ok: false,
        checks: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { ok: tck.every((report) => report.ok), ...base, tck };
}

interface RouteReport {
  route: string;
  ok: boolean;
  diagnostics: { severity: "info"; method: string; url: string }[];
  checks: { id: string; status: string; severity: string; message?: string }[];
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
