import { readCampaignFile } from "../apps/gateway/src/campaign-file.ts";
import { campaignsPath } from "../apps/gateway/src/env.ts";

const file = process.argv[2] ?? campaignsPath;
try {
  const { campaigns } = await readCampaignFile(file);
  console.log(`Validated ${campaigns.length} campaign(s)`);
} catch (error) {
  const reason = error instanceof TypeError ? error.message : "file could not be read as JSON";
  console.error(`Campaign configuration rejected: ${reason}`);
  process.exitCode = 1;
}
