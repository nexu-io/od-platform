import { readFile } from "node:fs/promises";
import { isInAppPath } from "@opendesignai/contracts";
import { readCampaignDocument } from "../../../registry/campaign-schema.ts";

export async function readCampaignFile(path: string | URL) {
  return readCampaignDocument(JSON.parse(await readFile(path, "utf8")), isInAppPath);
}
