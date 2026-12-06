import { readFile } from "node:fs/promises";
import { isInAppPath } from "@opendesignai/contracts";
import { readCampaignDocument } from "../../../registry/campaign-schema.ts";
import { campaignsPath } from "./env.ts";

const file = process.argv[2] ?? campaignsPath;
try {
  const { campaigns } = readCampaignDocument(JSON.parse(await readFile(file, "utf8")), isInAppPath);
  console.log(`Validated ${campaigns.length} campaign(s)`);
} catch (error) {
  const reason = error instanceof TypeError ? error.message : "file could not be read as JSON";
  console.error(`Campaign configuration rejected: ${reason}`);
  process.exitCode = 1;
}
