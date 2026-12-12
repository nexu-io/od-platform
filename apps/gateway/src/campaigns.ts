import { createHash } from "node:crypto";
import { CAMPAIGNS_TTL_MS } from "../../../registry/campaign-schema.ts";
import { readCampaignFile } from "./campaign-file.ts";

function snapshot(
  campaigns: Awaited<ReturnType<typeof readCampaignFile>>["campaigns"],
  releaseId?: string,
) {
  const document = { schemaVersion: 1 as const, campaigns };
  const hash = createHash("sha256")
    .update(JSON.stringify([releaseId, document]))
    .digest("base64url");
  return { document, etag: `W/"date-${hash}"` };
}

export function campaignSource(path?: string | URL, now = Date.now, releaseId?: string) {
  let current = snapshot([], releaseId);
  let refreshAt = -Infinity;
  let reading: Promise<void> | undefined;

  async function refresh() {
    try {
      if (!path) return;
      const { campaigns } = await readCampaignFile(path);
      current = snapshot(campaigns, releaseId);
    } catch (error) {
      const reason = error instanceof TypeError ? error.message : "file could not be read as JSON";
      console.warn(`[od-gateway] campaign configuration rejected: ${reason}`);
    } finally {
      refreshAt = now() + CAMPAIGNS_TTL_MS;
    }
  }

  return async () => {
    if (!reading && now() >= refreshAt) {
      reading = refresh().finally(() => {
        reading = undefined;
      });
    }
    await reading;
    return { ...current, serverTime: new Date(now()) };
  };
}
