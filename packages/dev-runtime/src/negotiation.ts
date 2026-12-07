import { isPlainObject, negotiate, type NegotiationResult } from "@opendesignai/contracts";
import type { ShellMeta } from "./shell-meta.ts";

export interface DevNegotiationOptions {
  manifestPath: string;
  productContractsVersion?: string | undefined;
  hasProductService?: boolean;
  readProblem?: string | undefined;
}

export interface DevNegotiationDiagnostics {
  level: "error" | "warn" | "info";
  manifestPath: string;
  devRuntimeVersion: string;
  contractsVersion: string;
  productContractsVersion?: string;
  versionMismatch: boolean;
  manifestSpecVersion?: string;
  supportedSpecVersion: string;
  offeredCapabilities: string[];
  negotiation: NegotiationResult;
  guidance: string[];
}

const upgrade = "npm install -D @opendesignai/dev-runtime@alpha";

export function checkDevNegotiation(
  manifest: unknown,
  shell: ShellMeta,
  { manifestPath, productContractsVersion, hasProductService, readProblem }: DevNegotiationOptions,
): DevNegotiationDiagnostics {
  const { devRuntimeVersion, contractsVersion } = shell;
  const offer = hasProductService ? shell.offerWithProductService : shell.offer;
  const negotiation = negotiate(readProblem ? null : manifest, offer);
  if (readProblem) negotiation.problems = [{ path: "$", message: readProblem }];
  const { outcome, missingOptional, degraded } = negotiation;
  const versionMismatch =
    productContractsVersion !== undefined && productContractsVersion !== contractsVersion;
  const specVersion = isPlainObject(manifest) ? manifest.specVersion : undefined;
  const guidance: string[] = [];

  if (outcome === "invalid-manifest") {
    guidance.push(
      `Fix the manifest at ${manifestPath} using the validation problems below and save it.`,
    );
  } else if (!negotiation.load) {
    guidance.push(
      `Update the development shell with \`${upgrade}\` and check the manifest versions.`,
    );
    if (outcome === "missing-required-capabilities")
      guidance.push("Move capabilities the product can run without to od.optionalCapabilities.");
  }
  if (missingOptional.length || degraded.length)
    guidance.push("Check serviceUrl and services.product for capabilities that require a backend.");
  if (versionMismatch)
    guidance.push(
      `Align the contracts versions used by the product and the shell with \`${upgrade}\`.`,
    );

  return {
    level: !negotiation.load ? "error" : guidance.length ? "warn" : "info",
    manifestPath,
    devRuntimeVersion,
    contractsVersion,
    ...(productContractsVersion && { productContractsVersion }),
    versionMismatch,
    ...(typeof specVersion === "string" && { manifestSpecVersion: specVersion }),
    supportedSpecVersion: offer.specVersion,
    offeredCapabilities: offer.capabilities.map(({ name, version }) => `${name}@${version}`),
    negotiation,
    guidance,
  };
}

export function formatNegotiationDiagnostics(diagnostics: DevNegotiationDiagnostics): string {
  const { guidance, ...result } = diagnostics;
  return [
    `[od-dev-runtime] ${result.level.toUpperCase()}: ${result.negotiation.outcome}`,
    JSON.stringify(result, null, 2),
    ...guidance,
  ].join("\n");
}
