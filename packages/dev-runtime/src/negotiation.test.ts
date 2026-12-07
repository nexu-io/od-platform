import { expect, test } from "vitest";
import manifest from "../../../fixtures/product-alpha/open-design.json" with { type: "json" };
import { checkDevNegotiation, formatNegotiationDiagnostics } from "./negotiation.ts";
import type { ShellMeta } from "./shell-meta.ts";

const offer = {
  specVersion: "1",
  capabilities: [{ name: "models", version: "1", status: "available" as const }],
};
const shell: ShellMeta = {
  devRuntimeVersion: "0.1.0-alpha.0",
  contractsVersion: "0.1.0-alpha.1",
  offer: { ...offer, capabilities: [] },
  offerWithProductService: offer,
};
const product = { ...manifest, od: { ...manifest.od, capabilities: ["models@1"] } };

test("reports the capability and contracts version mismatch with an upgrade command", () => {
  const diagnostics = checkDevNegotiation(product, shell, {
    manifestPath: "open-design.json",
    productContractsVersion: "0.1.0-alpha.2",
  });
  expect(diagnostics).toMatchObject({
    level: "error",
    versionMismatch: true,
    negotiation: { outcome: "missing-required-capabilities", missingRequired: ["models@1"] },
  });
  expect(formatNegotiationDiagnostics(diagnostics)).toContain(
    "npm install -D @opendesignai/dev-runtime@alpha",
  );
});

test("uses the offer with a configured backend and treats version drift as advisory", () => {
  const diagnostics = checkDevNegotiation(product, shell, {
    manifestPath: "open-design.json",
    productContractsVersion: "0.1.0-alpha.2",
    hasProductService: true,
  });
  expect(diagnostics).toMatchObject({
    level: "warn",
    negotiation: { load: true, missingRequired: [] },
  });
});

test("reports a read failure with its manifest path", () => {
  const diagnostics = checkDevNegotiation(null, shell, {
    manifestPath: "config/open-design.json",
    readProblem: "The manifest must contain valid JSON",
  });
  expect(diagnostics).toMatchObject({
    level: "error",
    negotiation: {
      outcome: "invalid-manifest",
      problems: [{ message: "The manifest must contain valid JSON" }],
    },
  });
  expect(formatNegotiationDiagnostics(diagnostics)).toContain("config/open-design.json");
});
