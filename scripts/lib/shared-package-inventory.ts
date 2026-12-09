import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { assertIndex } from "./contract-index.ts";
import { fileSha256 } from "./gateway-inventory.ts";
import { checkPublishedApi } from "./published-api.ts";
import { sharedApiConfig, sharedSnapshotFiles } from "./shared-api-config.ts";

function snapshots(root: string, directory: string, expected: string[]) {
  const api = join(root, "packages", directory, "api");
  const hashes = Object.fromEntries(
    readdirSync(api)
      .filter((file) => file.endsWith(".api.d.ts"))
      .toSorted()
      .map((file) => [file, fileSha256(join(api, file))]),
  );
  if (expected.some((file) => !hashes[file])) throw new Error(`Missing ${directory} API snapshots`);
  assertIndex(expected, Object.keys(hashes).toSorted(), `${directory} API snapshots`);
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
  const config = sharedApiConfig(root);
  const sdkConfig = config.find((pkg) => pkg.directory === "shell-sdk")!;
  const contractConfig = config.find((pkg) => pkg.directory === "contracts")!;
  const sdkSnapshots = snapshots(root, "shell-sdk", sharedSnapshotFiles(sdkConfig));
  const contractReportEvidence = {
    ...evidence,
    sdkSnapshots,
    contractsSnapshots: snapshots(root, "contracts", sharedSnapshotFiles(contractConfig)),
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
