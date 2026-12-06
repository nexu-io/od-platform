import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isInAppPath } from "@opendesignai/contracts";
import { CAMPAIGNS_TTL_MS, readCampaignDocument } from "../../../registry/campaign-schema.ts";

export async function readCampaignFile(path: string | URL) {
  return readCampaignDocument(JSON.parse(await readFile(path, "utf8")), isInAppPath);
}

function snapshot(campaigns: ReturnType<typeof readCampaignDocument>["campaigns"]) {
  const document = { schemaVersion: 1 as const, campaigns };
  const hash = createHash("sha256").update(JSON.stringify(document)).digest("base64url");
  return { document, etag: `W/"${hash}"` };
}

export function campaignSource(path?: string | URL, now = Date.now) {
  let current = snapshot([]);
  let refreshAt = -Infinity;
  let reading: Promise<void> | undefined;

  async function refresh() {
    try {
      if (!path) return;
      const { campaigns } = await readCampaignFile(path);
      current = snapshot(campaigns);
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
