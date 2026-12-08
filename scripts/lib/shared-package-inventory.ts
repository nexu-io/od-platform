import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileSha256 } from "./gateway-inventory.ts";
import { checkPublishedApi } from "./published-api.ts";

function snapshots(root: string, directory: string, expected: string[]) {
  const api = join(root, "packages", directory, "api");
  const hashes = Object.fromEntries(
    readdirSync(api)
      .filter((file) => file.endsWith(".api.d.ts"))
      .toSorted()
      .map((file) => [file, fileSha256(join(api, file))]),
  );
  if (expected.some((file) => !hashes[file])) {
    throw new Error(`Missing ${directory} API snapshots`);
  }
  return hashes;
}

export async function sharedPackageInventory(root: string) {
  const evidence = await checkPublishedApi(root);
  const breaking = evidence.packages.flatMap((pkg) => pkg.breaking);
  if (breaking.length)
    throw new Error(`Published API compatibility failed:\n${breaking.join("\n")}`);
  const contracts = evidence.packages.find(
    (pkg) => pkg.candidate.name === "@opendesignai/contracts",
  );
  const sdk = evidence.packages.find((pkg) => pkg.candidate.name === "@opendesignai/shell-sdk");
  if (!contracts || !sdk) throw new Error("Missing shared package compatibility evidence");
  const sdkSnapshots = snapshots(root, "shell-sdk", [
    "shell-sdk.api.d.ts",
    "shell-sdk-react.api.d.ts",
  ]);
  const contractReportEvidence = {
    ...evidence,
    sdkSnapshots,
    contractsSnapshots: snapshots(root, "contracts", [
      "contracts.api.d.ts",
      "contracts-capabilities.api.d.ts",
      "contracts-testing.api.d.ts",
    ]),
  };
  const contractReport = `sha256:${createHash("sha256").update(JSON.stringify(contractReportEvidence)).digest("hex")}`;
  return {
    contracts: {
      version: contracts.candidate.version,
      api: contractReportEvidence.contractsSnapshots,
    },
    shellSdk: {
      version: sdk.candidate.version,
      snapshots: sdkSnapshots,
      npmSource: "workspace:packages/shell-sdk",
    },
    contractReport,
    contractReportEvidence,
  };
}
