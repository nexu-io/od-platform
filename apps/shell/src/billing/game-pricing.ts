import { isPlainObject } from "@opendesignai/contracts";
import { gamePricing } from "../../../../registry/ogsd-game.ts";
import { browserStorage } from "../storage/persistence.ts";

// @temporary game-year-end-pricing
export function gameCampaign(at: number) {
  return at >= Date.parse("2026-12-10T17:00:00+08:00") &&
    at < Date.parse("2027-01-02T00:00:00+08:00")
    ? "year_end_2026"
    : undefined;
}

const marketing = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

function landing(key: string, raw: unknown) {
  if (typeof raw !== "string") return;
  if (key === "tracking_context") return /^[0-9a-f-]{36}$/iu.test(raw) ? raw : undefined;
  const value = raw.trim();
  return value && value.length <= 128 && !/\p{Cc}/u.test(value) ? value : undefined;
}

function storedAttribution() {
  try {
    const data: unknown = JSON.parse(
      browserStorage("session").getItem(gamePricing.landingStorageKey) ?? "null",
    );
    if (isPlainObject(data)) return data;
  } catch {
    // fail-open: The current URL still supplies attribution when session storage is unavailable.
    return;
  }
}

export function gameHeaderHref(href: string | undefined, entryId: string, at: Date) {
  if (!href) return;
  const url = new URL(href);
  const params = url.searchParams;
  params.set("od_origin", gamePricing.trackingProduct);
  params.set("od_entry_id", gamePricing.trackingProduct + "-" + entryId);
  params.set("od_placement_id", gamePricing.placement);
  const campaign = gameCampaign(at.getTime());
  if (campaign) params.set("od_campaign_id", campaign);
  const query = new URLSearchParams(location.search);
  const stored = storedAttribution();
  const fresh = marketing.some((key) => landing(key, query.get(key)));
  for (const key of [...marketing, "od_campaign_id", "tracking_context"]) {
    const utm = marketing.includes(key);
    if (utm) params.delete(key);
    const value =
      landing(key, query.get(key)) ?? (utm && fresh ? undefined : landing(key, stored?.[key]));
    if (value) params.set(key, value);
  }
  return url.href;
}
