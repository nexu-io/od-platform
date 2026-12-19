import config from "./ogsd-public.json" with { type: "json" };
export const overlayOrigin = "https://apps.open-design.powerformer.net";
export const ogsdOrigin = config.origin;
export const ogsdBase = config.base;
export const ogsdApi = config.api;
export const ogsdDual = config.dual;

export const gamePricing = config.pricing;
export const gameSubscription = "/settings/subscription";
export const gameBillingPath = ogsdApi + "/account/billing";

export function dualGamePath(path: string) {
  return path === gameBillingPath || /^\/api\/game\/web-publish\/(?:motion|design)\//u.test(path);
}

export function gameStudioPath(path: string) {
  if (!path.startsWith(ogsdBase)) return false;
  const suffix = path.slice(ogsdBase.length);
  if (/^(?:\/explore)?\/?$/u.test(suffix)) return true;
  const segment = /^\/(?:editor|play)\/([^/]+)\/?$/u.exec(suffix)?.[1];
  if (!segment || /%(?!20|[89a-f])/iu.test(segment)) return false;
  try {
    const id = decodeURIComponent(segment);
    return id.trim() === id && /^[\p{L}\p{M}\p{N}_~ -]+$/u.test(id);
  } catch {
    // fail-open: malformed bookmark segments do not identify a mounted page.
    return false;
  }
}
