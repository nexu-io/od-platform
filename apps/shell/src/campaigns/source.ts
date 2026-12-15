import { isInAppPath } from "@opendesignai/contracts";
import {
  CAMPAIGNS_PATH,
  CAMPAIGNS_TTL_MS,
  readCampaignDocument,
  type Campaign,
} from "../../../../registry/campaign-schema.ts";
import { readResponse, requestService } from "../service.ts";

export const CAMPAIGNS_ID = "campaigns@1";

export interface InlineCampaigns {
  document: string;
  receivedAt: number;
}

export function createCampaignSource(initial?: InlineCampaigns, prefix = "") {
  let campaigns: Campaign[] = [];
  let skew = 0;
  let checkedAt = -Infinity;
  let pending: Promise<void> | undefined;
  let acceptAttributionOnly = true;
  const listeners = new Set<() => void>();

  function apply(raw: unknown, headers?: Headers, elapsed = 0) {
    let document: ReturnType<typeof readCampaignDocument>;
    try {
      document = readCampaignDocument(raw, isInAppPath, !!headers && acceptAttributionOnly);
    } catch {
      // fail-open: an invalid document keeps the last validated campaigns and clock.
      return;
    }
    if (!headers && !document.serverTime) return;
    const serverTime = Date.parse(document.serverTime ?? headers?.get("Date") ?? "");
    const age = Number(headers?.get("Age"));
    const cachedFor = Number.isSafeInteger(age) && age >= 0 ? age * 1000 : 0;
    const servedAt = serverTime + cachedFor + elapsed;
    skew = Number.isFinite(new Date(servedAt).getTime()) ? servedAt - Date.now() : 0;
    campaigns = document.campaigns;
    if (campaigns.some(({ revision }) => revision !== undefined)) acceptAttributionOnly = false;
    return true;
  }

  if (initial) {
    try {
      const now = performance.now();
      const receivedAt = Math.min(initial.receivedAt, now);
      if (apply(JSON.parse(initial.document), undefined, now - receivedAt)) checkedAt = receivedAt;
    } catch {
      // fail-open: malformed inline data falls back to the campaigns endpoint.
    }
  }

  const refreshDelay = () => checkedAt + CAMPAIGNS_TTL_MS - performance.now();

  async function load() {
    const response = await requestService(prefix + CAMPAIGNS_PATH);
    if (!response?.ok || !apply(await readResponse(response), response.headers)) return;
    for (const listener of listeners) listener();
  }

  return {
    refresh() {
      if (pending || refreshDelay() > 0) return pending;
      checkedAt = performance.now();
      pending = load().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    refreshDelay,
    read: () => campaigns,
    now: (at = Date.now()) => at + skew,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
